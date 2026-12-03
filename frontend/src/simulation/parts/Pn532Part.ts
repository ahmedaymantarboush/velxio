/**
 * Pn532Part.ts — the PN532 NFC reader (I2C, 0x24), modelled where a driver
 * can tell it from the chip.
 *
 * THE PART. The PN532 is not a register file. It is a small computer behind
 * an I2C slave interface: the host writes a *frame*, the chip answers with an
 * ACK frame and then with a response frame, and every read begins with a
 * status byte that says whether there is a frame to take. The interface is
 * UM0701-02 §6.2.4, and the parts of it that a driver actually depends on are
 * modelled here:
 *
 *   - the frame parser (preamble, 00 FF, LEN/LCS, TFI, data, DCS, postamble)
 *     with the ACK (00 00 FF 00 FF 00), NACK (00 00 FF FF 00 00) and error
 *     frame (00 00 FF 01 FF 7F 81 00) of §6.2.1;
 *   - the status byte: RDY = 1 when a frame is waiting, 0 when none is
 *     (§6.2.4), and the rule that a STOP before the frame has been read
 *     throws the rest of it away ("the remaining bytes are lost");
 *   - SAMConfiguration, InListPassiveTarget, InDataExchange,
 *     InCommunicateThru, InRelease, InDeselect, RFConfiguration and
 *     GetFirmwareVersion (§7.2.2, §7.2.10, §7.3.1, §7.3.5, §7.3.8, §7.3.9,
 *     §7.3.10, §7.3.11).
 *
 * THE RF SIDE. Everything past the antenna is `simulation/nfc/nfcAir.ts`: the
 * chip turns its field on, and then does on the air exactly what a real one
 * does — REQA, anticollision at both cascade levels, SELECT, HLTA — and hands
 * the tag's own commands through InDataExchange. The tag part (NTAG215, next)
 * answers on the same air; this part never knows a tag's memory, only what
 * the tag transmitted. The contract is docs/nfc-air-spec.md.
 *
 * WHAT IT REFUSES TO FAKE. Two tags in the field report a collision instead
 * of one being picked silently; a modulation other than 106 kbps Type A
 * reports no target with a note in the monitor; a tag answering with a bad
 * CRC is a checksum error (status 0x13), not a mute tag. Each of those is a
 * thing the user would find on the bench, and the monitor says which.
 *
 * WHERE THE FIRMWARE'S BYTES COME FROM. `test/fixtures/i2c-vectors/pn532.json`
 * holds the traffic of the Adafruit_PN532 driver (and of the hand-written
 * sequences every PN532 tutorial uses) with the bytes each read must return.
 * This model and the worker's twin (backend/app/services/esp32_i2c_slaves.py,
 * Pn532Slave) both replay that file, so they cannot drift apart.
 */

import type { I2CDevice } from '../I2CBusManager';
import { attachI2cPart, parseI2cAddress } from './i2cPart';
import { PartSimulationRegistry, type AnySimulator } from './PartSimulationRegistry';
import { isSyntheticChipPin } from '../customChips/syntheticPins';
import { setBoardPinDrive, type BoardPinHost } from '../customChips/busNets';
import { HIGHZ_DRIVE, Strength } from '../customChips/busLogic';
import { useSimulatorStore } from '../../store/useSimulatorStore';
import {
  CASCADE_TAG,
  HLTA,
  REQA,
  WUPA,
  anticollisionFrame,
  bcc,
  crcAOk,
  selectFrame,
  withCrcA,
} from '../nfc/iso14443a';
import { cardsOnAir, exchange, onNfcAirChange, setField, type NfcAnswer } from '../nfc/nfcAir';

/** The 7-bit I2C address of a PN532 in I2C mode (UM0701-02 §6.1.1.3: 0x48 8-bit). */
export const PN532_ADDRESS = 0x24;

/**
 * What this model does with what it is told, as one table: the frame bytes,
 * the command codes, and the status codes a driver branches on. It is
 * `PN532_RULES` of test/fixtures/i2c-vectors/pn532.json, and the tests hold
 * the two copies together (i2c-vector-parity.test.ts, test_i2c_vector_parity.py).
 * Section numbers are UM0701-02.
 */
export const PN532_RULES = {
  /** 7-bit address (§6.1.1.3). */
  address: PN532_ADDRESS,
  /** The RDY bit of the status byte that opens every read (§6.2.4). */
  status_ready: 0x01,
  /** §6.2.1.3 */
  ack_frame: [0x00, 0x00, 0xff, 0x00, 0xff, 0x00],
  /** §6.2.1.4: host to PN532 only, asks for the last response again. */
  nack_frame: [0x00, 0x00, 0xff, 0xff, 0x00, 0x00],
  /** §6.2.1.5 */
  error_frame: [0x00, 0x00, 0xff, 0x01, 0xff, 0x7f, 0x81, 0x00],
  /** §7.2.2: IC, firmware version, revision, supported modulations. */
  firmware: [0x32, 0x01, 0x06, 0x07],
  tfi_host: 0xd4,
  tfi_pn532: 0xd5,
  commands: {
    get_firmware_version: 0x02,
    sam_configuration: 0x14,
    rf_configuration: 0x32,
    in_list_passive_target: 0x4a,
    in_data_exchange: 0x40,
    in_communicate_thru: 0x42,
    in_deselect: 0x44,
    in_release: 0x52,
  },
  /** §7.1, the ones a sketch can see. */
  status: {
    ok: 0x00,
    timeout: 0x01,
    checksum: 0x13,
    invalid_context: 0x27,
  },
  /** §7.2.10: Normal, Virtual Card, Wired Card, Dual Card. */
  sam_modes: [0x01, 0x02, 0x03, 0x04],
  /** The only modulation modelled (§7.3.5 BrTy). */
  brty_type_a_106: 0x00,
} as const;

/** Where the reader's frames go. The air by default; a test may hand in its own. */
export interface Pn532Air {
  setField(readerId: string, on: boolean, channel?: string): void;
  exchange(req: { sourceId: string; frame: ArrayLike<number>; channel?: string }): NfcAnswer[];
}

const realAir: Pn532Air = { setField, exchange };

export interface Pn532Options {
  /** The component id: the reader's identity on the air and in the worker. */
  sourceId?: string;
  /** The air. Defaults to the process-wide bus. */
  air?: Pn532Air;
  /** Read at delivery, so retuning the property needs no re-attach. */
  channel?: () => string;
  /** A note for the board's monitor, in the bus diagnostics' own channel. */
  onNote?: (code: string, message: string) => void;
  /** Called when the antenna turns on or off, for the module's lamp. */
  onFieldChange?: (on: boolean) => void;
  address?: number;
}

/** A target InListPassiveTarget activated, as the chip remembers it (§7.3.5). */
interface Pn532Target {
  tg: number;
  uid: number[];
  atqa: number[];
  sak: number;
}

/**
 * The frame a PN532 sends: 00 00 FF LEN LCS TFI data DCS 00 (§6.2.1.1).
 * LCS makes LEN + LCS 0x00; DCS makes the sum from TFI to DCS 0x00.
 */
export function pn532Frame(tfi: number, data: readonly number[]): number[] {
  const body = [tfi & 0xff, ...data.map((b) => b & 0xff)];
  const len = body.length;
  const lcs = (0x100 - len) & 0xff;
  const sum = body.reduce((a, b) => a + b, 0) & 0xff;
  const dcs = (0x100 - sum) & 0xff;
  return [0x00, 0x00, 0xff, len, lcs, ...body, dcs, 0x00];
}

export class VirtualPn532 implements I2CDevice {
  readonly address: number;
  private readonly sourceId: string;
  private readonly air: Pn532Air;
  private readonly channel: () => string;
  private readonly note: (code: string, message: string) => void;
  private readonly fieldChanged: (on: boolean) => void;

  /** Bytes written since the last complete frame. */
  private rx: number[] = [];
  /** Frames waiting for the host to read them, oldest first. */
  private pending: number[][] = [];
  /** The last response, for a host NACK (§6.2.1.4). */
  private lastResponse: number[] | null = null;

  /** The read in progress: `null` until a read START. */
  private readBuf: number[] | null = null;
  private readPos = 0;
  /** Whether `readBuf` is a status byte followed by the head of `pending`. */
  private readFromPending = false;

  /** The field this reader turned on. */
  private fieldOn = false;
  /**
   * Called when what the IRQ pad does may have changed. The host that drives
   * the pin reads intPad() again. DELIBERATELY PARALLEL to the worker's
   * Pn532Slave (backend/app/services/esp32_i2c_slaves.py): same five change
   * points, same levels. Edit one, edit the other.
   */
  onIntChange: (() => void) | null = null;

  /**
   * What the IRQ pad does now: low while a frame is pending (UM0701-02
   * §6.2.4 "data ready"), high otherwise. Driven high rather than released:
   * a sketch that sets the pin to a plain INPUT has no pull-up of its own.
   * Low only while there is something to read, and back to high on the host's
   * read of the frame, never on a timer.
   */
  intPad(): 'low' | 'high' {
    return this.pending.length > 0 ? 'low' : 'high';
  }

  /** The target activated by InListPassiveTarget, if any. */
  private target: Pn532Target | null = null;
  /** SAMConfiguration, as last accepted (§7.2.10). */
  private samMode = 0x01;

  constructor(opts: Pn532Options = {}) {
    this.address = opts.address ?? PN532_ADDRESS;
    this.sourceId = opts.sourceId ?? 'pn532';
    this.air = opts.air ?? realAir;
    this.channel = opts.channel ?? (() => '');
    this.note = opts.onNote ?? (() => {});
    this.fieldChanged = opts.onFieldChange ?? (() => {});
  }

  // ── I2C, as the bus fabric calls it ───────────────────────────────────────

  writeByte(value: number): boolean {
    this.rx.push(value & 0xff);
    this.pump();
    return true;
  }

  /** A read START: the status byte first, then the frame it announces. */
  start(read: boolean): void {
    if (!read) return;
    this.readFromPending = this.pending.length > 0;
    this.readBuf = this.readFromPending
      ? [PN532_RULES.status_ready, ...this.pending[0]]
      : [0x00];
    this.readPos = 0;
  }

  readByte(): number {
    if (!this.readBuf) {
      // A host that reads without a START: the status byte, as the fabric
      // always sends one before a read phase.
      this.start(true);
    }
    const buf = this.readBuf!;
    if (this.readPos < buf.length) return buf[this.readPos++] & 0xff;
    // Past the end of the frame: the chip has nothing more to say until the
    // host asks again.
    return 0x00;
  }

  stop(): void {
    // "If an I2C STOP condition is sent before a complete frame is read, the
    // remaining bytes are lost" (§6.2.4). A status-only poll (one byte) is
    // not a frame read: the frame stays for the next read.
    const shifted = this.readFromPending && this.readPos > 1;
    if (shifted) this.pending.shift();
    this.readBuf = null;
    this.readPos = 0;
    this.readFromPending = false;
    if (shifted) this.onIntChange?.();                          // change point 2
  }

  /** The MCU was reset: the chip kept its supply, the run did not. */
  boardReset(): void {
    this.rx = [];
    this.pending = [];
    this.lastResponse = null;
    this.onIntChange?.();                                       // change point 5
    this.readBuf = null;
    this.readPos = 0;
    this.readFromPending = false;
    this.target = null;
    this.samMode = 0x01;
    this.setFieldOn(false);
  }

  /** SAMConfiguration mode last accepted. For the tests. */
  get sam(): number {
    return this.samMode;
  }

  /** For the element's lamp and the tests. */
  get fieldIsOn(): boolean {
    return this.fieldOn;
  }

  /** The UID of the activated target, or null. For the element's label and tests. */
  get selectedUid(): string | null {
    return this.target
      ? this.target.uid.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('')
      : null;
  }

  // ── The frame parser (§6.2.1) ─────────────────────────────────────────────

  private pump(): void {
    // Sync on 00 FF: everything before it is preamble (§6.2.1.6).
    let sync = -1;
    for (let i = 0; i + 1 < this.rx.length; i++) {
      if (this.rx[i] === 0x00 && this.rx[i + 1] === 0xff) {
        sync = i;
        break;
      }
    }
    if (sync < 0) {
      // Keep the last byte: a 00 that ends this chunk may open the sync.
      if (this.rx.length > 1) this.rx = this.rx.slice(-1);
      return;
    }
    const rest = this.rx.slice(sync + 2);
    if (rest.length < 2) return;
    const len = rest[0];
    const lcs = rest[1];

    // ACK from the host: it aborts whatever the chip was doing (§6.2.1.3).
    if (len === 0x00 && lcs === 0xff) {
      this.rx = [];
      const had = this.pending.length > 0;
      this.pending = [];
      if (had) this.onIntChange?.();                            // change point 3
      return;
    }
    // NACK from the host: send the last response again (§6.2.1.4).
    if (len === 0xff && lcs === 0x00) {
      this.rx = [];
      if (this.lastResponse) {
        this.pending.push([...this.lastResponse]);
        this.onIntChange?.();                                   // change point 4
      }
      return;
    }
    if (((len + lcs) & 0xff) !== 0x00) {
      // A frame the chip cannot trust is not acknowledged at all: the host
      // times out waiting for its ACK, which is what a bad LCS does on the
      // bench.
      this.rx = [];
      return;
    }
    if (rest.length < 2 + len + 1) return; // the rest of the frame is still coming
    const body = rest.slice(2, 2 + len);
    const dcs = rest[2 + len];
    const sum = (body.reduce((a, b) => a + b, 0) + dcs) & 0xff;
    if (sum !== 0x00) {
      this.rx = [];
      return;
    }
    this.rx = [];
    if (body[0] !== PN532_RULES.tfi_host || body.length < 2) {
      this.rx = [];
      return;
    }
    this.command(body.slice(1));
  }

  // ── Commands (§7) ─────────────────────────────────────────────────────────

  private command(params: number[]): void {
    const code = params[0];
    const args = params.slice(1);
    // The chip acknowledges a frame it received before it answers it.
    this.pushFrame([...PN532_RULES.ack_frame]);
    const response = this.execute(code, args);
    this.pushFrame(response);
  }

  private pushFrame(frame: number[]): void {
    this.pending.push(frame);
    this.onIntChange?.();                                       // change point 1
    if (frame[2] === 0xff && frame[3] === 0x01) return; // an error frame is not a response
    this.lastResponse = frame;
  }

  private execute(code: number, args: number[]): number[] {
    switch (code) {
      case PN532_RULES.commands.get_firmware_version:
        return pn532Frame(PN532_RULES.tfi_pn532, [0x03, ...PN532_RULES.firmware]);

      case PN532_RULES.commands.sam_configuration:
        return this.samConfiguration(args);

      case PN532_RULES.commands.rf_configuration:
        // Nothing to configure that changes what a sketch can see: the field
        // is the air's, and the retry parameters belong to a timing model
        // this part does not have.
        return pn532Frame(PN532_RULES.tfi_pn532, [0x33]);

      case PN532_RULES.commands.in_list_passive_target:
        return pn532Frame(PN532_RULES.tfi_pn532, this.listPassiveTarget(args));

      case PN532_RULES.commands.in_data_exchange:
        return pn532Frame(PN532_RULES.tfi_pn532, this.dataExchange(args));

      case PN532_RULES.commands.in_communicate_thru:
        return pn532Frame(PN532_RULES.tfi_pn532, this.communicateThru(args));

      case PN532_RULES.commands.in_deselect:
        return pn532Frame(PN532_RULES.tfi_pn532, this.deselect(args));

      case PN532_RULES.commands.in_release:
        return pn532Frame(PN532_RULES.tfi_pn532, this.release(args));

      default:
        // known-gaps KG-010
        this.note('nfc-command-unmodelled', `PN532 command 0x${code.toString(16)} is not modelled`);
        return [...PN532_RULES.error_frame];
    }
  }

  /** §7.2.10: Mode[, Timeout[, IRQ]]. Virtual Card needs its timeout. */
  private samConfiguration(args: number[]): number[] {
    const mode = args[0];
    if (mode === undefined || !(PN532_RULES.sam_modes as readonly number[]).includes(mode)) {
      return [...PN532_RULES.error_frame];
    }
    if (mode === 0x02 && args[1] === undefined) return [...PN532_RULES.error_frame];
    this.samMode = mode;
    return pn532Frame(PN532_RULES.tfi_pn532, [0x15]);
  }

  /**
   * §7.3.5: D4 4A MaxTg BrTy [InitiatorData] → D5 4B NbTg [Tg SENS_RES SEL_RES
   * NFCIDLength NFCID1 [ATS]].
   *
   * The chip does the activation on the air, not on a table: REQA (then WUPA
   * for a tag that was HALTed), anticollision at cascade level 1, SELECT, and
   * level 2 when the first byte is the cascade tag.
   */
  private listPassiveTarget(args: number[]): number[] {
    const maxTg = args[0] ?? 0x01;
    const brTy = args[1] ?? PN532_RULES.brty_type_a_106;
    if (brTy !== PN532_RULES.brty_type_a_106) {
      this.note(
        'nfc-modulation-unmodelled',
        `PN532 BrTy 0x${brTy.toString(16)} (not 106 kbps Type A) is not modelled`,
      );
      this.target = null;
      return [0x4b, 0x00];
    }
    this.setFieldOn(true);

    let answers = this.ask(Uint8Array.of(REQA));
    if (!answers.length) answers = this.ask(Uint8Array.of(WUPA));
    if (!answers.length) {
      this.target = null;
      return [0x4b, 0x00];
    }
    if (answers.length > 1) {
      this.note(
        'nfc-collision',
        `${answers.length} tags answered in the field; one target at a time is modelled`,
      );
      this.target = null;
      return [0x4b, 0x00];
    }
    const atqa = answers[0].frame;
    if (atqa.length < 2) {
      this.target = null;
      return [0x4b, 0x00];
    }

    const cl1 = this.ask(anticollisionFrame(1));
    const f1 = cl1[0]?.frame;
    if (!f1 || f1.length < 5 || bcc(f1.subarray(0, 4)) !== f1[4]) {
      this.note('nfc-anticollision', 'the tag answered no usable anticollision frame');
      this.target = null;
      return [0x4b, 0x00];
    }
    const sel1 = this.ask(selectFrame(1, f1.subarray(0, 4)));
    const s1 = sel1[0]?.frame;
    if (!s1 || s1.length < 3 || !crcAOk(s1)) {
      this.note('nfc-select', 'the tag did not answer SELECT at cascade level 1');
      this.target = null;
      return [0x4b, 0x00];
    }
    let sak = s1[0];
    let uid: number[] = Array.from(f1.subarray(0, 4));

    if (f1[0] === CASCADE_TAG) {
      const cl2 = this.ask(anticollisionFrame(2));
      const f2 = cl2[0]?.frame;
      if (!f2 || f2.length < 5 || bcc(f2.subarray(0, 4)) !== f2[4]) {
        this.note('nfc-anticollision', 'the tag answered no usable level 2 anticollision frame');
        this.target = null;
        return [0x4b, 0x00];
      }
      const sel2 = this.ask(selectFrame(2, f2.subarray(0, 4)));
      const s2 = sel2[0]?.frame;
      if (!s2 || s2.length < 3 || !crcAOk(s2)) {
        this.note('nfc-select', 'the tag did not answer SELECT at cascade level 2');
        this.target = null;
        return [0x4b, 0x00];
      }
      sak = s2[0];
      uid = [...Array.from(f1.subarray(1, 4)), ...Array.from(f2.subarray(0, 4))];
    }

    this.target = { tg: 1, uid, atqa: [atqa[0], atqa[1]], sak };
    void maxTg; // 0x02 is accepted, and one target is activated: see the collision note
    return [0x4b, 0x01, 0x01, atqa[0], atqa[1], sak, uid.length, ...uid];
  }

  /** §7.3.8: D4 40 Tg [DataOut] → D5 41 Status [DataIn]. */
  private dataExchange(args: number[]): number[] {
    const tg = (args[0] ?? 0) & 0x3f;
    if (!this.target || tg !== this.target.tg) {
      return [0x41, PN532_RULES.status.invalid_context];
    }
    const out = args.slice(1);
    const answers = this.ask(withCrcA(out));
    if (!answers.length) return [0x41, PN532_RULES.status.timeout];
    const frame = answers[0].frame;
    // A one-byte answer is the 4-bit ACK/NAK of NTAG21x (spec §6): no CRC_A.
    if (frame.length === 1) return [0x41, PN532_RULES.status.ok, frame[0]];
    if (!crcAOk(frame)) return [0x41, PN532_RULES.status.checksum];
    return [0x41, PN532_RULES.status.ok, ...Array.from(frame.subarray(0, frame.length - 2))];
  }

  /** §7.3.9: D4 42 [DataOut] → D5 43 Status [DataIn]. */
  private communicateThru(args: number[]): number[] {
    if (!this.fieldOn) return [0x43, PN532_RULES.status.timeout];
    const answers = this.ask(withCrcA(args));
    if (!answers.length) return [0x43, PN532_RULES.status.timeout];
    const frame = answers[0].frame;
    // A one-byte answer is the 4-bit ACK/NAK of NTAG21x (spec §6): no CRC_A.
    if (frame.length === 1) return [0x43, PN532_RULES.status.ok, frame[0]];
    if (!crcAOk(frame)) return [0x43, PN532_RULES.status.checksum];
    return [0x43, PN532_RULES.status.ok, ...Array.from(frame.subarray(0, frame.length - 2))];
  }

  /** §7.3.10: D4 44 Tg → D5 45 Status. HLTA is what a 106 kbps Type A target gets. */
  private deselect(args: number[]): number[] {
    const tg = (args[0] ?? 0) & 0xff;
    if (tg !== 0x00 && (!this.target || tg !== this.target.tg)) {
      return [0x45, PN532_RULES.status.invalid_context];
    }
    if (this.target) this.ask(withCrcA(HLTA));
    return [0x45, PN532_RULES.status.ok];
  }

  /** §7.3.11: D4 52 Tg → D5 53 Status. The field goes off with the target. */
  private release(args: number[]): number[] {
    const tg = (args[0] ?? 0) & 0xff;
    if (tg !== 0x00 && (!this.target || tg !== this.target.tg)) {
      return [0x53, PN532_RULES.status.invalid_context];
    }
    this.target = null;
    this.setFieldOn(false);
    return [0x53, PN532_RULES.status.ok];
  }

  // ── The air ───────────────────────────────────────────────────────────────

  private ask(frame: ArrayLike<number>): NfcAnswer[] {
    return this.air.exchange({ sourceId: this.sourceId, frame, channel: this.channel() });
  }

  private setFieldOn(on: boolean): void {
    if (this.fieldOn === on) return;
    this.fieldOn = on;
    this.air.setField(this.sourceId, on, this.channel());
    this.fieldChanged(on);
  }
}

// ── The part ────────────────────────────────────────────────────────────────

/**
 * The PN532's IRQ pad on the board pin it is wired to (the tab's half of the
 * worker's `irq_pin`). Copied from hostMpu6050Int (ProtocolParts.ts) without
 * its wake timer: the PN532 only moves at bus events, which call onIntChange.
 * The pad is one driver of the pin's net, STRONG low while a frame is pending
 * and STRONG high otherwise, so the level reaches the guest's input register
 * and its pin interrupt. Not used when the worker owns the pad (part.remote).
 */
export function hostPn532Irq(
  device: VirtualPn532,
  simulator: AnySimulator,
  pin: number,
  componentId: string,
): () => void {
  const host = simulator.pinManager as unknown as BoardPinHost | undefined;
  const sink = (level: boolean) => {
    try {
      simulator.setPinState(pin, level);
    } catch {
      /* the board is not up yet */
    }
  };
  const driverId = `${componentId}::IRQ`;
  const onNet = !!host && typeof host.triggerPinChange === 'function';
  let last: 'low' | 'high' | null = null;
  const refresh = (): void => {
    const pad = device.intPad();
    if (pad === last) return;
    last = pad;
    const level = pad === 'high' ? 1 : 0;
    if (onNet) {
      setBoardPinDrive(host!, pin, driverId, { value: level, strength: Strength.STRONG }, sink);
    } else {
      // A board with no pin nets: the level goes straight to the guest.
      sink(pad === 'high');
    }
  };
  device.onIntChange = refresh;
  refresh();
  return () => {
    device.onIntChange = null;
    if (onNet) setBoardPinDrive(host!, pin, driverId, HIGHZ_DRIVE, sink);
  };
}

/**
 * The PN532 module (I2C). Its wires put it on the bus; its channel property
 * puts it in a room with the tags that share it.
 */
PartSimulationRegistry.register('pn532', {
  attachEvents: (element, simulator, getPin, componentId) => {
    const el = element as HTMLElement & { setFieldOn?: (on: boolean) => void };
    const { components } = useSimulatorStore.getState();
    const comp = components.find((c) => c.id === componentId);
    const address = parseI2cAddress(comp?.properties?.i2cAddress, PN532_ADDRESS);
    const channel = String(comp?.properties?.channel ?? '');
    const channelOf = () => String(
      useSimulatorStore.getState().components.find((c) => c.id === componentId)?.properties?.channel
        ?? channel,
    );

    let part: ReturnType<typeof attachI2cPart> | null = null;
    const device = new VirtualPn532({
      sourceId: componentId ?? 'pn532',
      address,
      channel: channelOf,
      onFieldChange: (on) => {
        el.setFieldOn?.(on);
        // The field changed, so the set of cards a guest can reach changed
        // too: the worker's copy is handed the new set.
        part?.updateWorker({ cards: cardsOnAir(channelOf()) });
      },
    });

    // The worker's copy answers the guest, and it cannot call this tab inside
    // a bus read: it is handed the field's cards in its record and kept in
    // step (docs/nfc-air-spec.md §8).
    // A board pin, not a rail (-1) and not a net between chips. The worker
    // drives it low while a frame is waiting and high otherwise.
    const wiredIrq = getPin('IRQ');
    const irqPin =
      wiredIrq !== null && wiredIrq >= 0 && !isSyntheticChipPin(wiredIrq) ? wiredIrq : null;
    part = attachI2cPart({
      simulator,
      componentId,
      device,
      pins: { scl: 'SCL', sda: 'SDA' },
      worker: {
        type: 'pn532',
        props: { cards: cardsOnAir(channelOf()), ...(irqPin !== null ? { irq_pin: irqPin } : {}) },
      },
    });
    // A QEMU board's worker drives the pad itself; this one answers every
    // board whose firmware runs in the tab.
    const releaseIrq =
      irqPin !== null && !part.remote ? hostPn532Irq(device, simulator, irqPin, componentId) : null;

    // A tag that joins or leaves the room while the sketch runs has to reach
    // the worker's copy: the field-change hook above only fires when THIS tab
    // sees the antenna command, and a QEMU worker answers its guest itself.
    // Parts attach in canvas order, so the tag is normally later than the
    // reader and the reader's first record carried no cards at all.
    const stopAir = onNfcAirChange(() => {
      part?.updateWorker({ cards: cardsOnAir(channelOf()) });
    });

    // The record the bridge sends at the start of a run carries whatever the
    // air held when the part ATTACHED, which is normally nothing: parts attach
    // in canvas order, so the reader is attached before the tag that answers
    // it. Push the current set once the run is under way (the bridge registers
    // its parts on start, so a push before that lands on no record).
    let wasRunning = useSimulatorStore.getState().boards.some((b) => b.running);
    const stopRun = useSimulatorStore.subscribe((state) => {
      const running = state.boards.some((b) => b.running);
      if (running && !wasRunning) {
        setTimeout(() => part?.updateWorker({ cards: cardsOnAir(channelOf()) }), 1500);
      }
      wasRunning = running;
    });

    return () => {
      releaseIrq?.();
      stopRun();
      stopAir();
      part?.dispose();
    };
  },
});
