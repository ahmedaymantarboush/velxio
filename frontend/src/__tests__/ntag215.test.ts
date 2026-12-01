/**
 * NTAG215 — the tag on the NFC air.
 *
 * Three groups, the three ways a tag part is wrong:
 *   1. the real flow: a reader walks REQA, anticollision, SELECT at both
 *      cascade levels, then READ / WRITE / NDEF / PWD_AUTH through the air;
 *   2. the negative control: every way a frame can be wrong must fail the way
 *      the silicon does (silence or a NAK) and leave the memory alone;
 *   3. unwired: a tag with no reader, no field or the wrong channel is mute.
 *
 * The reader here is a few lines of test code, not the PN532 part: this file
 * pins the tag against the air contract (docs/nfc-air-spec.md) on its own.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import '../simulation/parts';
import { PartSimulationRegistry } from '../simulation/parts/PartSimulationRegistry';
import { applyNfcTagWrite, buildNtag215, ntagById } from '../simulation/nfc/Ntag215Part';
import { exchange, listenNfc, nfcAirStats, resetNfcAir, setField } from '../simulation/nfc/nfcAir';
import {
  anticollisionFrame,
  bcc,
  crcAOk,
  selectFrame,
  uidHex,
  withCrcA,
  HLTA,
} from '../simulation/nfc/iso14443a';
import { ACK, Ntag215 } from '../simulation/nfc/Ntag215';
import { encodeMessage, readNdef, recordText, uriRecord, wrapTlv } from '../simulation/nfc/ndef';

const READER = 'reader-1';
const UID = '04A1B2C3D4E5F6';

function makeElement(props: Record<string, unknown> = {}): HTMLElement {
  return {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
    setFieldOn: vi.fn(),
    ...props,
  } as unknown as HTMLElement;
}

function attach(
  props: Record<string, unknown> = {},
  id = 'tag-1',
): { el: HTMLElement; release: () => void } {
  const el = makeElement(props);
  const logic = PartSimulationRegistry.get('ntag215')!;
  const release = logic.attachEvents!(el, {} as never, () => null, id);
  return { el, release };
}

/** One exchange, expecting at most one tag. */
function tx(frame: ArrayLike<number>, channel?: string): Uint8Array | null {
  const a = exchange({ sourceId: READER, frame: Uint8Array.from(Array.from(frame)), channel });
  expect(a.length).toBeLessThanOrEqual(1);
  return a.length ? a[0].frame : null;
}

/** The sequence a PN532 runs for InListPassiveTarget. Returns the 7-byte UID. */
function selectTag(wake = false): string {
  const atqa = tx([wake ? 0x52 : 0x26]);
  expect(Array.from(atqa!)).toEqual([0x44, 0x00]);
  const c1 = tx(anticollisionFrame(1))!;
  expect(c1.length).toBe(5);
  expect(c1[0]).toBe(0x88);
  expect(bcc(c1.slice(0, 4))).toBe(c1[4]);
  const s1 = tx(selectFrame(1, c1.slice(0, 4)))!;
  expect(crcAOk(s1)).toBe(true);
  expect(s1[0]).toBe(0x04); // SAK: UID not complete
  const c2 = tx(anticollisionFrame(2))!;
  expect(c2.length).toBe(5);
  expect(bcc(c2.slice(0, 4))).toBe(c2[4]);
  const s2 = tx(selectFrame(2, c2.slice(0, 4)))!;
  expect(crcAOk(s2)).toBe(true);
  expect(s2[0]).toBe(0x00); // SAK: complete, Type 2, no 14443-4
  return uidHex([...c1.slice(1, 4), ...c2.slice(0, 4)]);
}

/** A command with CRC out, its payload (CRC checked and stripped) back. */
function cmd(bytes: number[]): { raw: Uint8Array | null; data: Uint8Array | null } {
  const raw = tx(withCrcA(bytes));
  if (!raw) return { raw, data: null };
  if (raw.length === 1) return { raw, data: raw };
  expect(crcAOk(raw)).toBe(true);
  return { raw, data: raw.slice(0, raw.length - 2) };
}

beforeEach(() => resetNfcAir());

describe('crc_a — the arithmetic both sides share', () => {
  it('matches the published check vectors', () => {
    expect(Array.from(withCrcA([0x30, 0x00]))).toEqual([0x30, 0x00, 0x02, 0xa8]);
    expect(Array.from(withCrcA([0x50, 0x00]))).toEqual([0x50, 0x00, 0x57, 0xcd]);
  });
});

describe('ntag215 — the real flow through the air', () => {
  it('is found, selected through both cascade levels, and reports its 7-byte UID', () => {
    attach({ uid: UID });
    setField(READER, true);
    expect(selectTag()).toBe(UID);
  });

  it('reads its own header: UID bytes, BCCs and the capability container', () => {
    attach({ uid: UID });
    setField(READER, true);
    selectTag();
    const r = cmd([0x30, 0x00]).data!;
    expect(r.length).toBe(16);
    // page 0: UID0..2, BCC0; page 1: UID3..6; page 2: BCC1, internal, locks; page 3: CC
    expect(Array.from(r.slice(0, 3))).toEqual([0x04, 0xa1, 0xb2]);
    expect(r[3]).toBe(0x88 ^ 0x04 ^ 0xa1 ^ 0xb2);
    expect(Array.from(r.slice(4, 8))).toEqual([0xc3, 0xd4, 0xe5, 0xf6]);
    expect(r[8]).toBe(0xc3 ^ 0xd4 ^ 0xe5 ^ 0xf6);
    expect(Array.from(r.slice(12, 16))).toEqual([0xe1, 0x10, 0x3e, 0x00]); // NTAG215 CC
  });

  it('answers GET_VERSION as an NTAG215 with 504 bytes of user memory', () => {
    attach();
    setField(READER, true);
    selectTag();
    expect(Array.from(cmd([0x60]).data!)).toEqual([0x00, 0x04, 0x04, 0x02, 0x01, 0x00, 0x11, 0x03]);
  });

  it('reads the NDEF text it was configured with', () => {
    attach({ uid: UID, ndefType: 'text', ndefText: 'hello velxio' });
    setField(READER, true);
    selectTag();
    const user: number[] = [];
    for (let p = 4; p < 16; p += 4) user.push(...cmd([0x30, p]).data!);
    const recs = readNdef(Uint8Array.from(user))!;
    expect(recs.map(recordText)).toEqual(['hello velxio']);
  });

  it('FAST_READ returns exactly the range, WRITE then READ round trips, and the part is told', () => {
    const { el } = attach({ uid: UID });
    setField(READER, true);
    selectTag();
    expect(Array.from(cmd([0xa2, 10, 0xde, 0xad, 0xbe, 0xef]).data!)).toEqual([ACK]);
    // WRITE sends the tag to nowhere: still ACTIVE, so read straight back.
    expect(Array.from(cmd([0x3a, 10, 11]).data!.slice(0, 4))).toEqual([0xde, 0xad, 0xbe, 0xef]);
    expect(cmd([0x3a, 10, 11]).data!.length).toBe(8);
    expect((el as unknown as { memoryHex: string }).memoryHex.slice(10 * 8, 10 * 8 + 8)).toBe(
      'deadbeef',
    );
  });

  it('a reader writes an NDEF message with plain WRITEs and it reads back as NDEF', () => {
    attach({ uid: UID });
    setField(READER, true);
    selectTag();
    const tlv = wrapTlv(encodeMessage([uriRecord('https://velxio.dev/nfc')]));
    const padded = new Uint8Array(Math.ceil(tlv.length / 4) * 4);
    padded.set(tlv);
    for (let i = 0; i < padded.length; i += 4) {
      expect(Array.from(cmd([0xa2, 4 + i / 4, ...padded.slice(i, i + 4)]).data!)).toEqual([ACK]);
    }
    const tag = ntagById('tag-1')!;
    expect(readNdef(tag.userMemory)!.map(recordText)).toEqual(['https://velxio.dev/nfc']);
    // and through the air
    const user: number[] = [];
    for (let p = 4; p < 12; p += 4) user.push(...cmd([0x30, p]).data!);
    expect(readNdef(Uint8Array.from(user))!.map(recordText)).toEqual(['https://velxio.dev/nfc']);
  });

  it('PWD_AUTH with the right password returns PACK and opens the protected pages', () => {
    attach({ uid: UID, password: 'DEADC0DE', pack: 'BEEF' });
    setField(READER, true);
    selectTag();
    expect(Array.from(cmd([0xa2, 8, 1, 2, 3, 4]).data!)).toEqual([0x00]); // protected: NAK
    selectTag(); // a NAK drops the tag; select again
    expect(Array.from(cmd([0x1b, 0xde, 0xad, 0xc0, 0xde]).data!)).toEqual([0xbe, 0xef]);
    expect(Array.from(cmd([0xa2, 8, 1, 2, 3, 4]).data!)).toEqual([ACK]);
    expect(Array.from(cmd([0x30, 8]).data!.slice(0, 4))).toEqual([1, 2, 3, 4]);
  });

  it('HLTA silences the tag until the field is cycled, then it is found again', () => {
    attach({ uid: UID });
    setField(READER, true);
    selectTag();
    expect(tx(withCrcA(HLTA))).toBeNull();
    expect(tx([0x26])).toBeNull(); // REQA does not wake a HALTed tag
    expect(Array.from(tx([0x52])!)).toEqual([0x44, 0x00]); // WUPA does
    setField(READER, false);
    setField(READER, true);
    expect(selectTag()).toBe(UID);
  });

  it('the worker snapshot carries the field contents and a write from the worker lands in the tab', () => {
    attach({ uid: UID, ndefType: 'text', ndefText: 'x' });
    setField(READER, true);
    const tag = ntagById('tag-1')!;
    const snap = tag.snapshot();
    expect(snap.uid).toBe(UID);
    expect(snap.atqa).toBe('4400');
    expect(snap.pages.length).toBe(135);
    expect(snap.pages[3]).toBe('E1103E00');
    expect(snap.pages[133]).toBe('00000000'); // PWD never leaves as a page
    expect(applyNfcTagWrite({ uid: UID, page: 20, data: 'CAFEBABE' })).toBe(true);
    expect(Array.from(tag.page(20))).toEqual([0xca, 0xfe, 0xba, 0xbe]);
  });

  it('counts NFC reads when the counter is on, once per field session', () => {
    attach({ uid: UID });
    const tag = ntagById('tag-1')!;
    tag.mem[132 * 4] |= 0x10; // NFC_CNT_EN
    setField(READER, true);
    selectTag();
    cmd([0x30, 4]);
    cmd([0x30, 4]);
    expect(Array.from(cmd([0x39, 0x02]).data!)).toEqual([1, 0, 0]);
  });
});

describe('ntag215 — negative control: wrong frames fail like the silicon', () => {
  it('a SELECT with the wrong BCC or the wrong UID bytes is not answered', () => {
    attach({ uid: UID });
    setField(READER, true);
    tx([0x26]);
    const c1 = tx(anticollisionFrame(1))!;
    const bad = withCrcA([0x93, 0x70, ...c1.slice(0, 4), c1[4] ^ 0x01]);
    expect(tx(bad)).toBeNull();
    const other = withCrcA([0x93, 0x70, 0x88, 0x04, 0x00, 0x00, 0x88 ^ 0x04]);
    expect(tx(other)).toBeNull();
    expect(tx(withCrcA([0x30, 0]))).toBeNull(); // never selected: no command is heard
  });

  it('a SELECT with a bad CRC is not answered and does not select the tag', () => {
    attach({ uid: UID });
    setField(READER, true);
    tx([0x26]);
    const c1 = tx(anticollisionFrame(1))!;
    const sel = selectFrame(1, c1.slice(0, 4));
    sel[sel.length - 1] ^= 0xff;
    expect(tx(sel)).toBeNull();
  });

  it('a command with a bad CRC answers NAK 1 and drops the tag out of ACTIVE', () => {
    attach({ uid: UID });
    setField(READER, true);
    selectTag();
    const f = withCrcA([0x30, 0x00]);
    f[f.length - 1] ^= 0x55;
    expect(Array.from(tx(f)!)).toEqual([0x01]);
    expect(tx(withCrcA([0x30, 0x00]))).toBeNull(); // IDLE now: needs a new select
    expect(selectTag()).toBe(UID);
  });

  it('writes to a locked page, to page 0, and out of range are refused and change nothing', () => {
    attach({ uid: UID, ndefType: 'text', ndefText: 'keep', locked: true });
    const tag = ntagById('tag-1')!;
    const before = Array.from(tag.mem);
    setField(READER, true);
    for (const page of [4, 20, 0, 1, 135, 200]) {
      selectTag();
      expect(Array.from(cmd([0xa2, page, 9, 9, 9, 9]).data!)).toEqual([0x00]);
    }
    expect(Array.from(tag.mem)).toEqual(before);
  });

  it('a wrong password is a NAK, the pages stay protected and AUTHLIM ends the guessing', () => {
    attach({ uid: UID, password: '11223344', pack: '0102' });
    const tag = ntagById('tag-1')!;
    tag.mem[132 * 4] = (tag.mem[132 * 4] & ~0x07) | 0x02; // AUTHLIM = 2
    setField(READER, true);
    selectTag();
    expect(Array.from(cmd([0x1b, 0, 0, 0, 0]).data!)).toEqual([0x00]);
    selectTag();
    expect(Array.from(cmd([0x1b, 0, 0, 0, 1]).data!)).toEqual([0x00]);
    selectTag();
    // the limit is reached: even the right password now answers NAK 4
    expect(Array.from(cmd([0x1b, 0x11, 0x22, 0x33, 0x44]).data!)).toEqual([0x04]);
    selectTag();
    expect(Array.from(cmd([0xa2, 8, 1, 1, 1, 1]).data!)).toEqual([0x00]);
  });

  it('PWD and PACK never read back, and a read-protected tag refuses reads until PWD_AUTH', () => {
    attach({ uid: UID, password: 'AABBCCDD', pack: '1234', protect: 'readwrite' });
    setField(READER, true);
    selectTag();
    expect(Array.from(cmd([0x30, 4]).data!)).toEqual([0x00]);
    selectTag();
    cmd([0x1b, 0xaa, 0xbb, 0xcc, 0xdd]);
    expect(cmd([0x30, 132]).data!.length).toBe(16);
    const r = cmd([0x30, 131]).data!; // CFG0, CFG1, PWD, PACK
    expect(Array.from(r.slice(8, 16))).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('the capability container is one-time programmable: a write can only add bits', () => {
    attach({ uid: UID });
    setField(READER, true);
    selectTag();
    cmd([0xa2, 3, 0x00, 0x00, 0x00, 0x00]);
    expect(Array.from(cmd([0x30, 3]).data!.slice(0, 4))).toEqual([0xe1, 0x10, 0x3e, 0x00]);
    cmd([0xa2, 3, 0x00, 0x00, 0x00, 0x01]);
    expect(Array.from(cmd([0x30, 3]).data!.slice(0, 4))).toEqual([0xe1, 0x10, 0x3e, 0x01]);
  });

  it('static lock bits lock a page for good, and cannot be cleared again', () => {
    attach({ uid: UID });
    setField(READER, true);
    selectTag();
    cmd([0xa2, 2, 0, 0, 0x00, 0x01]); // L8: lock page 8
    selectTag(true);
    expect(Array.from(cmd([0xa2, 8, 1, 2, 3, 4]).data!)).toEqual([0x00]);
    selectTag();
    expect(Array.from(cmd([0xa2, 2, 0, 0, 0x00, 0x00]).data!)).toEqual([ACK]);
    selectTag(true);
    expect(Array.from(cmd([0xa2, 8, 1, 2, 3, 4]).data!)).toEqual([0x00]); // still locked
  });

  it('a tag whose answer has a wrong CRC is not mute: the reader can see the CRC is bad', () => {
    attach({ uid: UID });
    setField(READER, true);
    selectTag();
    ntagById('tag-1')!.corruptAnswerCrc = true;
    const raw = tx(withCrcA([0x30, 0x00]))!;
    expect(raw.length).toBe(18);
    expect(crcAOk(raw)).toBe(false);
  });

  it('refuses a UID that begins with the cascade tag, and falls back for bad hex', () => {
    expect(() => new Ntag215({ uid: '88A1B2C3D4E5F6' })).toThrow();
    const warn = vi.fn();
    const t = buildNtag215({ uid: 'zzzz' }, warn);
    expect(warn).toHaveBeenCalled();
    expect(t.uidHex).toBe(UID);
  });

  it('two tags in the field both answer REQA, so the reader can see the collision', () => {
    attach({ uid: UID }, 'tag-a');
    attach({ uid: '04112233445566' }, 'tag-b');
    setField(READER, true);
    const a = exchange({ sourceId: READER, frame: Uint8Array.of(0x26) });
    expect(a.map((x) => x.tagId)).toEqual(['tag-a', 'tag-b']);
  });
});

describe('ntag215 — unwired: nothing in the field, nothing to hear', () => {
  it('with no reader field the tag answers nothing, however many times it is asked', () => {
    attach({ uid: UID });
    expect(tx([0x26])).toBeNull();
    expect(tx([0x52])).toBeNull();
    expect(tx(withCrcA([0x30, 0]))).toBeNull();
  });

  it('a reader that never turned its field on hears silence even with tags placed', () => {
    attach({ uid: UID });
    const answers = exchange({ sourceId: READER, frame: Uint8Array.of(0x26) });
    expect(answers).toEqual([]);
  });

  it('a tag that is in a field but never powered by it (field off) is silent, and field off ends the session', () => {
    attach({ uid: UID });
    setField(READER, true);
    selectTag();
    setField(READER, false);
    expect(ntagById('tag-1')!.state).toBe('OFF');
    expect(tx(withCrcA([0x30, 0]))).toBeNull();
    setField(READER, true);
    expect(tx(withCrcA([0x30, 0]))).toBeNull(); // powered up in IDLE: not selected
  });

  it('a tag on another channel does not hear this reader', () => {
    attach({ uid: UID, channel: 'door' });
    setField(READER, true, '');
    expect(tx([0x26])).toBeNull();
    setField(READER, false, '');
    setField(READER, true, 'Door'); // matching is trimmed and case-insensitive
    expect(Array.from(tx([0x26], 'Door')!)).toEqual([0x44, 0x00]);
  });

  it('a tag placed after the field was already on is powered at once', () => {
    setField(READER, true);
    attach({ uid: UID });
    expect(selectTag()).toBe(UID);
  });

  it('attaching asks for no pin, and releasing takes the tag off the air', () => {
    const el = makeElement({ uid: UID });
    const getPin = vi.fn(() => null);
    const release = PartSimulationRegistry.get('ntag215')!.attachEvents!(
      el,
      {} as never,
      getPin,
      'tag-x',
    );
    expect(getPin).not.toHaveBeenCalled();
    expect(nfcAirStats.tags).toBe(1);
    setField(READER, true);
    release();
    expect(nfcAirStats.tags).toBe(0);
    expect(ntagById('tag-x')).toBeUndefined();
    expect(tx([0x26])).toBeNull();
  });

  it('the part with a tag listener of someone else on the air does not disturb either', () => {
    const other = vi.fn(() => null);
    listenNfc('other', () => '', { onFrame: other });
    attach({ uid: UID });
    setField(READER, true);
    expect(selectTag()).toBe(UID);
    expect(other).toHaveBeenCalled();
  });
});
