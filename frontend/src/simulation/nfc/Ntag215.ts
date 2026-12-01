/**
 * Ntag215 — the silicon. NXP NTAG215, NFC Forum Type 2, ISO/IEC 14443-3A.
 *
 * This is the tag and nothing else: memory, the state machine, the cascade of
 * a 7-byte UID, CRC_A on every frame that carries one, and the command set.
 * It knows no canvas, no element and no reader. `Ntag215Part.ts` hangs it on
 * the air; the tests drive it straight.
 *
 * Source: NXP NTAG213/215/216 data sheet (Rev. 3.2). Where this file chooses
 * between readings the data sheet leaves open, the choice is marked MODEL.
 *
 * MEMORY. 135 pages of 4 bytes, 540 bytes:
 *   0-2    UID, BCC0, BCC1, internal byte, static lock bytes
 *   3      capability container (OTP: writes are OR-ed in)
 *   4-129  user memory, 504 bytes
 *   130    dynamic lock bytes
 *   131    CFG0 (MIRROR, MIRROR_PAGE, AUTH0)
 *   132    CFG1 (ACCESS: PROT, CFGLCK, NFC_CNT_EN, NFC_CNT_PWD_PROT, AUTHLIM)
 *   133    PWD   (never readable)
 *   134    PACK  (never readable)
 *
 * STATES. OFF (no field), IDLE, READY1, READY2, ACTIVE, HALT. Authentication
 * is a flag on ACTIVE (the data sheet's AUTHENTICATED state).
 *   - field on: IDLE, RAM state gone (auth, counter-bumped), EEPROM kept;
 *   - field off: OFF, so a HALTed tag is reachable again;
 *   - WUPA answers from every state; REQA only from IDLE/READY1/READY2;
 *   - HLTA in ACTIVE: HALT, no answer;
 *   - MODEL: a NAK drops the tag to IDLE and loses the authentication, as the
 *     silicon does. The next command needs a new select.
 *
 * ANSWERS. ACK and NAK are 4-bit frames, carried as one byte: ACK 0x0A,
 * NAK 0x0 invalid argument, 0x1 CRC or parity error, 0x4 counter overflow
 * (AUTHLIM reached), 0x5 EEPROM write error.
 *
 * NOT MODELLED. ASCII mirror, READ_SIG (originality signature), the
 * COMPATIBILITY_WRITE command, dynamic block-lock bits, tearing, timing.
 */

import {
  bcc,
  CASCADE_TAG,
  crcAOk,
  REQA,
  SEL_CL1,
  SEL_CL2,
  uidBytes as fromHex,
  uidHex as toHex,
  withCrcA,
  WUPA,
} from './iso14443a';
import { readNdef, type NdefRecord } from './ndef';
import type { NfcCardSnapshot, NfcFieldEvent, NfcFrameEvent, NfcTagSink } from './nfcAir';

/** HLTA opcode. */
const HLTA = 0x50;
/** ACK and NAK are 4-bit answers, carried as one byte holding the nibble. */
export const ACK = 0x0a;
export const NAK_INVALID = 0x00;
export const NAK_CRC = 0x01;
export const NAK_COUNTER_OVERFLOW = 0x04;
export const NAK_WRITE_ERROR = 0x05;

export const NTAG215_PAGES = 135;
export const NTAG215_BYTES = 540;
export const NTAG215_USER_FIRST = 4;
export const NTAG215_USER_LAST = 129;
export const NTAG215_USER_BYTES = 504;
export const PAGE_LOCK_DYN = 130;
export const PAGE_CFG0 = 131;
export const PAGE_CFG1 = 132;
export const PAGE_PWD = 133;
export const PAGE_PACK = 134;

export const ATQA = Uint8Array.of(0x44, 0x00);
export const SAK_CL1 = 0x04;
export const SAK_FINAL = 0x00;
/** GET_VERSION answer of an NTAG215: vendor 04, type 04, subtype 02, 1.0, 504 B, ISO 14443-3. */
export const VERSION_215 = Uint8Array.of(0x00, 0x04, 0x04, 0x02, 0x01, 0x00, 0x11, 0x03);

export type NtagState = 'OFF' | 'IDLE' | 'READY1' | 'READY2' | 'ACTIVE' | 'HALT';

export interface Ntag215Options {
  /** 7 bytes, or 14 hex characters. First byte must be 04 for NXP, never 88. */
  uid?: Uint8Array | string;
  /** Optional password and acknowledge. Setting a password arms AUTH0. */
  pwd?: Uint8Array | string;
  pack?: Uint8Array | string;
}

const toBytes = (v: Uint8Array | string, n: number, what: string): Uint8Array => {
  const b = typeof v === 'string' ? fromHex(v) : Uint8Array.from(v);
  if (b.length !== n) throw new Error(`${what} must be ${n} bytes, got ${b.length}`);
  return b;
};

export const DEFAULT_UID = '04A1B2C3D4E5F6';

export class Ntag215 {
  /** The whole memory, page 0 first. The tab is the truth for the twin. */
  readonly mem = new Uint8Array(NTAG215_BYTES);
  state: NtagState = 'OFF';
  authed = false;
  /** Negative PWD_AUTH attempts so far (the AUTHLIM counter). */
  authFails = 0;
  /** The 24-bit NFC counter. */
  counter = 0;
  /** Readers whose field powers this tag. */
  private powering = new Set<string>();
  private counterBumped = false;
  private cfgLocked = false;
  /** Called after any memory change a reader caused: (page, data). */
  onWrite: ((page: number, data: Uint8Array) => void) | null = null;
  /** Called when the tag gains or loses power (a field lamp, a snapshot). */
  onPower: ((powered: boolean) => void) | null = null;
  /** Fault injection for tests and the part's "bad CRC" negative control. */
  corruptAnswerCrc = false;

  constructor(opts: Ntag215Options = {}) {
    const uid = toBytes(opts.uid ?? DEFAULT_UID, 7, 'uid');
    if (uid[0] === CASCADE_TAG) throw new Error('first UID byte 0x88 is the cascade tag');
    this.mem.set(uid.slice(0, 3), 0);
    this.mem[3] = bcc([CASCADE_TAG, uid[0], uid[1], uid[2]]);
    this.mem.set(uid.slice(3, 7), 4);
    this.mem[8] = bcc(uid.slice(3, 7));
    this.mem[9] = 0x48; // internal
    // Static lock bytes 10, 11 and the dynamic lock bytes start open.
    this.mem.set([0xe1, 0x10, 0x3e, 0x00], 12); // CC: NDEF, v1.0, 496 bytes
    this.mem.set([0x03, 0x00, 0xfe, 0x00], 16); // an empty NDEF message
    this.mem.set([0x04, 0x00, 0x00, 0xff], PAGE_CFG0 * 4); // STRG_MOD_EN, AUTH0 = FF
    this.mem.set([0x00, 0x05, 0x00, 0x00], PAGE_CFG1 * 4);
    this.mem.set([0xff, 0xff, 0xff, 0xff], PAGE_PWD * 4);
    this.mem.set([0x00, 0x00, 0x00, 0x00], PAGE_PACK * 4);
    if (opts.pwd !== undefined) this.setPassword(opts.pwd, opts.pack);
  }

  get uid(): Uint8Array {
    const u = new Uint8Array(7);
    u.set(this.mem.slice(0, 3), 0);
    u.set(this.mem.slice(4, 8), 3);
    return u;
  }
  get uidHex(): string {
    return toHex(this.uid);
  }
  get powered(): boolean {
    return this.powering.size > 0;
  }
  get pwd(): Uint8Array {
    return this.mem.slice(PAGE_PWD * 4, PAGE_PWD * 4 + 4);
  }
  get pack(): Uint8Array {
    return this.mem.slice(PAGE_PACK * 4, PAGE_PACK * 4 + 2);
  }
  get auth0(): number {
    return this.mem[PAGE_CFG0 * 4 + 3];
  }
  get access(): number {
    return this.mem[PAGE_CFG1 * 4];
  }
  get userMemory(): Uint8Array {
    return this.mem.slice(NTAG215_USER_FIRST * 4, (NTAG215_USER_LAST + 1) * 4);
  }

  /** Page `p` as a copy. PWD and PACK read as zero, like the silicon. */
  page(p: number): Uint8Array {
    if (p === PAGE_PWD || p === PAGE_PACK) return new Uint8Array(4);
    return this.mem.slice(p * 4, p * 4 + 4);
  }

  /** Load pages straight into the EEPROM, bypassing locks (image import). */
  loadPage(p: number, data: Uint8Array): void {
    if (p < 0 || p >= NTAG215_PAGES || data.length !== 4) throw new Error('bad page');
    this.mem.set(data, p * 4);
  }

  /** Load a whole user-memory image from page 4, bypassing locks. */
  loadUser(data: Uint8Array): void {
    if (data.length > NTAG215_USER_BYTES) throw new Error('image larger than 504 bytes');
    this.mem.fill(0, NTAG215_USER_FIRST * 4, (NTAG215_USER_LAST + 1) * 4);
    this.mem.set(data, NTAG215_USER_FIRST * 4);
  }

  /** The NDEF records in user memory, or null if there is no NDEF TLV. */
  ndef(): NdefRecord[] | null {
    return readNdef(this.userMemory);
  }

  /**
   * Arm password protection: AUTH0 = `auth0` (default page 4, everything),
   * writes protected, or reads and writes when `readProtect` is set.
   */
  setPassword(
    pwd: Uint8Array | string,
    pack?: Uint8Array | string,
    auth0 = 4,
    readProtect = false,
  ): void {
    this.mem.set(toBytes(pwd, 4, 'pwd'), PAGE_PWD * 4);
    if (pack !== undefined) this.mem.set(toBytes(pack, 2, 'pack'), PAGE_PACK * 4);
    this.mem[PAGE_CFG0 * 4 + 3] = auth0 & 0xff;
    const acc = this.mem[PAGE_CFG1 * 4];
    this.mem[PAGE_CFG1 * 4] = readProtect ? acc | 0x80 : acc & 0x7f;
  }

  /** Lock every user page and the lock bytes themselves (read-only tag). */
  lockAll(): void {
    this.mem[10] = 0xff;
    this.mem[11] = 0xff;
    this.mem[PAGE_LOCK_DYN * 4] = 0xff;
    this.mem[PAGE_LOCK_DYN * 4 + 1] = 0xff;
    this.mem[PAGE_LOCK_DYN * 4 + 2] = 0xff;
  }

  // ─── the air ──────────────────────────────────────────────────────────

  /** What the part registers with `listenNfc`. */
  readonly sink: NfcTagSink = {
    onField: (ev: NfcFieldEvent) => this.field(ev.sourceId, ev.on),
    onFrame: (ev: NfcFrameEvent) => this.receive(ev.frame),
    // The worker's copy is built from this, and there the FIELD belongs to the
    // worker: a QEMU PN532 turns its antenna on inside the guest, so this tab
    // never sees the transition and `powered` stays false for ever. Gating the
    // snapshot on it meant the reader's record carried an empty card list and
    // the sketch read NO TAG while the tag sat plainly on the canvas. A tag on
    // the air is on the air; whether it is powered right now is the reader
    // copy's business (its Pn532Card starts IDLE and resets on a field cycle).
    card: () => this.snapshot(),
  };

  private field(readerId: string, on: boolean): void {
    const was = this.powered;
    if (on) this.powering.add(readerId);
    else this.powering.delete(readerId);
    const now = this.powered;
    if (now && !was) {
      this.state = 'IDLE';
      this.authed = false;
      this.counterBumped = false;
      this.cfgLocked = (this.access & 0x40) !== 0;
      this.onPower?.(true);
    } else if (!now && was) {
      this.state = 'OFF';
      this.authed = false;
      this.onPower?.(false);
    }
  }

  /** One frame in, the answer out (null = silence). */
  receive(frame: Uint8Array): Uint8Array | null {
    if (this.state === 'OFF' || frame.length === 0) return null;
    if (frame.length === 1 && frame[0] === WUPA) {
      this.state = 'READY1';
      this.authed = false;
      return this.out(ATQA);
    }
    if (frame.length === 1 && frame[0] === REQA) {
      if (this.state === 'ACTIVE' || this.state === 'HALT') return null;
      this.state = 'READY1';
      return this.out(ATQA);
    }
    switch (this.state) {
      case 'IDLE':
        return null;
      case 'READY1':
        return this.cascade(frame, SEL_CL1, 'READY2', SAK_CL1);
      case 'READY2':
        return this.cascade(frame, SEL_CL2, 'ACTIVE', SAK_FINAL);
      case 'HALT':
        return null;
      case 'ACTIVE':
        return this.command(frame);
    }
    return null;
  }

  /** Answer bytes, with CRC_A when `crc` and the bad-CRC fault when armed. */
  private out(b: Uint8Array): Uint8Array {
    return Uint8Array.from(b);
  }
  private outCrc(b: ArrayLike<number>): Uint8Array {
    const f = withCrcA(b);
    if (this.corruptAnswerCrc) f[f.length - 1] ^= 0xff;
    return f;
  }

  /** The 4 bytes of the cascade level: CT + UID0..2, or UID3..6. */
  private level(sel: number): Uint8Array {
    const u = this.uid;
    return sel === SEL_CL1
      ? Uint8Array.of(CASCADE_TAG, u[0], u[1], u[2])
      : Uint8Array.of(u[3], u[4], u[5], u[6]);
  }

  private cascade(frame: Uint8Array, sel: number, next: NtagState, sak: number): Uint8Array | null {
    if (frame[0] !== sel || frame.length < 2) {
      // Anything else in READY drops the tag back to waiting for a REQA/WUPA.
      this.state = 'IDLE';
      return null;
    }
    const lvl = this.level(sel);
    const full = Uint8Array.of(...lvl, bcc(lvl));
    const nvb = frame[1];
    if (nvb === 0x70) {
      // SELECT: 93 70 <4 bytes> <BCC> <CRC_A>
      if (frame.length !== 9 || !crcAOk(frame)) return null;
      for (let i = 0; i < 5; i++) if (frame[2 + i] !== full[i]) return null; // not for me
      this.state = next;
      return this.outCrc([sak]);
    }
    // ANTICOLLISION: NVB is (whole bytes << 4) | extra bits. Only whole bytes
    // of the level are modelled; a partial byte means the tag stays quiet.
    const bytes = (nvb >> 4) - 2;
    if ((nvb & 0x0f) !== 0 || bytes < 0 || bytes > 4 || frame.length !== 2 + bytes) return null;
    for (let i = 0; i < bytes; i++) if (frame[2 + i] !== full[i]) return null; // lost arbitration
    return this.out(full.slice(bytes));
  }

  private nak(code: number): Uint8Array {
    // A NAK sends the tag back to IDLE and clears the authentication.
    this.state = 'IDLE';
    this.authed = false;
    return Uint8Array.of(code);
  }

  /** Is `page` behind the password for this kind of access right now? */
  private protectedPage(page: number, write: boolean): boolean {
    const a0 = this.auth0;
    if (a0 > PAGE_PACK || page < a0 || this.authed) return false;
    return write ? true : (this.access & 0x80) !== 0;
  }

  private command(frame: Uint8Array): Uint8Array | null {
    if (frame.length < 3) {
      return this.nak(NAK_CRC);
    }
    if (!crcAOk(frame)) {
      return this.nak(NAK_CRC);
    }
    const body = frame.slice(0, frame.length - 2);
    const op = body[0];
    switch (op) {
      case HLTA:
        if (body.length === 2 && body[1] === 0x00) {
          this.state = 'HALT';
          this.authed = false;
          return null;
        }
        return this.nak(NAK_INVALID);
      case 0x60: // GET_VERSION
        if (body.length !== 1) return this.nak(NAK_INVALID);
        return this.outCrc(VERSION_215);
      case 0x30: // READ
        if (body.length !== 2) return this.nak(NAK_INVALID);
        return this.read(body[1], 4);
      case 0x3a: // FAST_READ
        if (body.length !== 3) return this.nak(NAK_INVALID);
        if (body[2] < body[1] || body[2] >= NTAG215_PAGES) return this.nak(NAK_INVALID);
        return this.read(body[1], body[2] - body[1] + 1, false);
      case 0xa2: // WRITE
        if (body.length !== 6) return this.nak(NAK_INVALID);
        return this.write(body[1], body.slice(2, 6));
      case 0x39: // READ_CNT
        if (body.length !== 2 || body[1] !== 0x02) return this.nak(NAK_INVALID);
        if ((this.access & 0x08) !== 0 && !this.authed) return this.nak(NAK_INVALID);
        return this.outCrc([
          this.counter & 0xff,
          (this.counter >> 8) & 0xff,
          (this.counter >> 16) & 0xff,
        ]);
      case 0x1b: // PWD_AUTH
        if (body.length !== 5) return this.nak(NAK_INVALID);
        return this.pwdAuth(body.slice(1, 5));
      default:
        return this.nak(NAK_INVALID);
    }
  }

  /**
   * READ returns 4 pages and wraps past the last page to page 0; FAST_READ
   * returns exactly the range asked and never wraps. Any protected page in the
   * range makes the whole command a NAK. MODEL: the data sheet says a protected
   * page answers NAK, and a mixed range is treated the same way.
   */
  private read(start: number, count: number, wrap = true): Uint8Array {
    if (start >= NTAG215_PAGES) return this.nak(NAK_INVALID);
    const out = new Uint8Array(count * 4);
    for (let i = 0; i < count; i++) {
      const p = wrap ? (start + i) % NTAG215_PAGES : start + i;
      if (this.protectedPage(p, false)) return this.nak(NAK_INVALID);
      out.set(this.page(p), i * 4);
    }
    if ((this.access & 0x10) !== 0 && !this.counterBumped) {
      this.counterBumped = true;
      this.counter = (this.counter + 1) & 0xffffff;
    }
    return this.outCrc(out);
  }

  private pwdAuth(given: Uint8Array): Uint8Array {
    const limit = this.access & 0x07;
    if (limit !== 0 && this.authFails >= limit) return this.nak(NAK_COUNTER_OVERFLOW);
    const pwd = this.pwd;
    let ok = true;
    for (let i = 0; i < 4; i++) if (given[i] !== pwd[i]) ok = false;
    if (!ok) {
      this.authFails++;
      return this.nak(NAK_INVALID);
    }
    this.authFails = 0;
    this.authed = true;
    return this.outCrc(this.pack);
  }

  /** Is the lock bit for user/lock page `page` set? */
  private pageLocked(page: number): boolean {
    const l0 = this.mem[10];
    const l1 = this.mem[11];
    if (page === 3) return (l0 & 0x08) !== 0;
    if (page >= 4 && page <= 7) return ((l0 >> page) & 1) === 1; // L4..L7: bits 4..7
    if (page >= 8 && page <= 15) return ((l1 >> (page - 8)) & 1) === 1; // L8..L15: bits 0..7
    if (page >= 16 && page <= NTAG215_USER_LAST) {
      const idx = Math.floor((page - 16) / 16); // 16 pages per dynamic lock bit
      return ((this.mem[PAGE_LOCK_DYN * 4] >> idx) & 1) === 1;
    }
    return false;
  }

  private write(page: number, data: Uint8Array): Uint8Array {
    if (page >= NTAG215_PAGES) return this.nak(NAK_INVALID);
    if (this.protectedPage(page, true)) return this.nak(NAK_INVALID);
    const base = page * 4;
    if (page <= 1) return this.nak(NAK_INVALID);
    if (page === 2) {
      // Only the two static lock bytes take a write, and only ever by adding
      // bits. A block-lock bit freezes the lock bits it covers.
      const l0 = this.mem[10];
      const l1 = this.mem[11];
      let frozen0 = 0;
      let frozen1 = 0;
      if (l0 & 0x01) frozen0 |= 0x08; // BL-OTP freezes the CC lock
      if (l0 & 0x02) {
        frozen0 |= 0xf0; // BL-9-4 freezes L4..L7 and L8, L9
        frozen1 |= 0x03;
      }
      if (l0 & 0x04) frozen1 |= 0xfc; // BL-15-10 freezes L10..L15
      this.mem[10] = l0 | (data[2] & ~frozen0 & 0xff);
      this.mem[11] = l1 | (data[3] & ~frozen1 & 0xff);
      this.changed(page);
      return Uint8Array.of(ACK);
    }
    if (page === 3) {
      if (this.pageLocked(3)) return this.nak(NAK_INVALID);
      for (let i = 0; i < 4; i++) this.mem[base + i] |= data[i]; // OTP
      this.changed(page);
      return Uint8Array.of(ACK);
    }
    if (page <= NTAG215_USER_LAST) {
      if (this.pageLocked(page)) return this.nak(NAK_INVALID);
      this.mem.set(data, base);
      this.changed(page);
      return Uint8Array.of(ACK);
    }
    switch (page) {
      case PAGE_LOCK_DYN:
        for (let i = 0; i < 3; i++) this.mem[base + i] |= data[i];
        this.changed(page);
        return Uint8Array.of(ACK);
      case PAGE_CFG0:
      case PAGE_CFG1:
        if (this.cfgLocked) return this.nak(NAK_INVALID);
        this.mem.set(data, base);
        this.changed(page);
        return Uint8Array.of(ACK);
      case PAGE_PWD:
        this.mem.set(data, base);
        this.changed(page);
        return Uint8Array.of(ACK);
      case PAGE_PACK:
        this.mem.set(data.slice(0, 2), base);
        this.changed(page);
        return Uint8Array.of(ACK);
    }
    return this.nak(NAK_INVALID);
  }

  private changed(page: number): void {
    // PWD and PACK never leave the tag, not even to the part's own listener.
    const shown = this.page(page);
    this.onWrite?.(page, shown);
  }

  /** The record the PN532 twin is sent: spec section 8. */
  snapshot(): NfcCardSnapshot {
    const pages: string[] = [];
    for (let p = 0; p < NTAG215_PAGES; p++) pages.push(toHex(this.page(p)));
    return {
      uid: this.uidHex,
      atqa: toHex(ATQA),
      sak: toHex([SAK_FINAL]),
      pages,
      pwd: toHex(this.pwd),
      pack: toHex(this.pack),
      auth: this.authed,
    };
  }
}
