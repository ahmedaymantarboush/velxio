/**
 * The real tag part under the real firmware: Adafruit_PN532 1.3.4 compiled for
 * an Uno reads the UID of an NTAG215 part on the air, writes page 4 and reads
 * it back; then the same reader model (driven frame by frame) runs the
 * password flow the sketch has no call for: PWD_AUTH, protected write, NAK.
 *
 * Groups: the real flow, the negative control (a locked tag, a wrong password,
 * the wrong channel), and unwired (the reader on no wire, no tag).
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { AVRSimulator } from '../simulation/AVRSimulator';
import { PinManager } from '../simulation/PinManager';
import { PartSimulationRegistry } from '../simulation/parts/PartSimulationRegistry';
import '../simulation/parts/Pn532Part';
import { resetNfcAir } from '../simulation/nfc/nfcAir';
import { busRegistry } from '../simulation/buses';
import type { BusDiagnostic } from '../simulation/buses';
import { bareBoard, wireI2cPins, clearBench } from './helpers/i2cBench';
import { VirtualPn532 } from '../simulation/parts/Pn532Part';
import '../simulation/nfc/Ntag215Part';
import { ntagById } from '../simulation/nfc/Ntag215Part';
import { Ntag215 } from '../simulation/nfc/Ntag215';

const HEX = readFileSync(
  fileURLToPath(
    new URL('./fixtures/avr-adafruit-pn532/avr-adafruit-pn532.ino.hex', import.meta.url),
  ),
  'utf-8',
);
const UNO = 'uno';
const SDA = 18;
const SCL = 19;
const PART = 'pn532';
const CYCLES_PER_MS = 16_000;

const listeners: Array<() => void> = [];

function bench(opts: { wired?: boolean } = {}) {
  const sim = new AVRSimulator(new PinManager(), 'uno');
  sim.loadHex(HEX);
  let out = '';
  sim.onSerialData = (ch: string) => {
    out += ch;
  };
  bareBoard(UNO, 'arduino-uno', sim);
  if (opts.wired !== false)
    wireI2cPins(PART, { boardId: UNO, pin: SDA }, { boardId: UNO, pin: SCL });
  const el = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} };
  PartSimulationRegistry.get('pn532')!.attachEvents!(
    el as unknown as HTMLElement,
    sim as never,
    () => null,
    PART,
  );
  const notes: BusDiagnostic[] = [];
  listeners.push(busRegistry.onDiagnostic((d) => notes.push(d)));
  const cycles = () => (sim as unknown as { cpu: { cycles: number } }).cpu.cycles;
  return {
    notes,
    out: () => out,
    /** Run until the sketch has printed a line matching `pattern`. */
    line(pattern: RegExp, withinMs = 6000): string {
      const limit = cycles() + withinMs * CYCLES_PER_MS;
      for (;;) {
        const hit = out
          .split('\n')
          .map((l) => l.trim())
          .find((l) => pattern.test(l));
        if (hit) return hit;
        if (cycles() >= limit) {
          throw new Error(
            `no line matching ${pattern} in ${withinMs} ms of guest time; printed ${JSON.stringify(out)}`,
          );
        }
        for (let i = 0; i < 20_000; i++) sim.step();
      }
    },
  };
}

const UID = '04A1B2C3D4E5F6';

/** Put a real NTAG215 part on the canvas, the way the canvas attaches it. */
function placeNtag(props: Record<string, unknown> = {}, id = 'ntag-1') {
  const el = {
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    uid: UID,
    ...props,
  };
  const release = PartSimulationRegistry.get('ntag215')!.attachEvents!(
    el as unknown as HTMLElement,
    {} as never,
    () => null,
    id,
  );
  listeners.push(release);
  return ntagById(id)!;
}

/** A PN532 command and its response, as bytes of the response frame body. */
function pn532(dev: VirtualPn532, body: number[]): number[] {
  const len = body.length + 1;
  const sum = body.reduce((a, b) => (a + b) & 0xff, 0xd4);
  const frame = [
    0x00,
    0x00,
    0xff,
    len,
    (0x100 - len) & 0xff,
    0xd4,
    ...body,
    (0x100 - sum) & 0xff,
    0x00,
  ];
  dev.start(false);
  frame.forEach((b) => dev.writeByte(b));
  dev.stop();
  dev.start(true);
  for (let i = 0; i < 7; i++) dev.readByte(); // status + ACK
  dev.stop();
  dev.start(true);
  dev.readByte(); // status
  const head = [dev.readByte(), dev.readByte(), dev.readByte(), dev.readByte(), dev.readByte()];
  const n = head[3];
  const data = Array.from({ length: n }, () => dev.readByte());
  dev.readByte();
  dev.readByte();
  dev.stop();
  return data; // D5, cmd+1, ...
}

beforeEach(() => resetNfcAir());
afterEach(() => {
  for (const off of listeners.splice(0)) off();
  resetNfcAir();
  clearBench();
});

describe('Adafruit_PN532 firmware reading the NTAG215 part', () => {
  it('reads the 7-byte UID, writes page 4 and reads it back through the tag memory', () => {
    const tag = placeNtag();
    const b = bench();
    expect(b.line(/^UID \w{14}$/)).toBe('UID ' + UID);
    expect(b.line(/^WRITE /)).toBe('WRITE ok');
    expect(b.line(/^PAGE4 \w{8}$/)).toBe('PAGE4 CAFEBABE');
    expect(Array.from(tag.page(4))).toEqual([0xca, 0xfe, 0xba, 0xbe]);
    expect(b.notes).toEqual([]);
  }, 120_000);

  it('PWD_AUTH through the reader: protected write refused, then PACK returned and the write lands', () => {
    placeNtag({ password: 'DEADC0DE', pack: 'BEEF' });
    const tag = ntagById('ntag-1')!;
    const dev = new VirtualPn532({ sourceId: 'reader' });
    const found = pn532(dev, [0x4a, 0x01, 0x00]);
    expect(found.slice(0, 3)).toEqual([0xd5, 0x4b, 0x01]);
    // Protected page: the tag NAKs, the reader says so, memory is untouched.
    const refused = pn532(dev, [0x40, 0x01, 0xa2, 0x08, 1, 2, 3, 4]);
    // The reader passes the tag's one-byte 4-bit answer through as data: NAK is 0, ACK is 0A.
    expect(refused.slice(0, 4)).toEqual([0xd5, 0x41, 0x00, 0x00]);
    expect(Array.from(tag.page(8))).toEqual([0, 0, 0, 0]);
    // A NAK drops the tag out of ACTIVE: list it again, then authenticate.
    pn532(dev, [0x4a, 0x01, 0x00]);
    const auth = pn532(dev, [0x40, 0x01, 0x1b, 0xde, 0xad, 0xc0, 0xde]);
    expect(auth.slice(0, 5)).toEqual([0xd5, 0x41, 0x00, 0xbe, 0xef]);
    const ok = pn532(dev, [0x40, 0x01, 0xa2, 0x08, 1, 2, 3, 4]);
    expect(ok.slice(0, 4)).toEqual([0xd5, 0x41, 0x00, 0x0a]);
    expect(Array.from(tag.page(8))).toEqual([1, 2, 3, 4]);
    const read = pn532(dev, [0x40, 0x01, 0x30, 0x08]);
    expect(read.slice(0, 7)).toEqual([0xd5, 0x41, 0x00, 1, 2, 3, 4]);
  });

  it('control: a wrong password is refused, PACK is not leaked and the pages stay protected', () => {
    placeNtag({ password: 'DEADC0DE', pack: 'BEEF' });
    const tag = ntagById('ntag-1')!;
    const dev = new VirtualPn532({ sourceId: 'reader' });
    pn532(dev, [0x4a, 0x01, 0x00]);
    const auth = pn532(dev, [0x40, 0x01, 0x1b, 0, 0, 0, 0]);
    expect(auth.slice(0, 4)).toEqual([0xd5, 0x41, 0x00, 0x00]); // NAK
    expect(auth.slice(3)).not.toContain(0xbe);
    expect(Array.from(tag.page(8))).toEqual([0, 0, 0, 0]);
  });

  it('control: a locked tag refuses the sketch write and page 4 keeps its bytes', () => {
    const tag = placeNtag({ locked: true });
    const before = Array.from(tag.page(4));
    const b = bench();
    expect(b.line(/^UID \w{14}$/)).toBe('UID ' + UID);
    // Adafruit_PN532 checks only the PN532 status, which is 0 for a tag NAK, so the
    // sketch may print "WRITE ok"; the proof is the memory and the read-back.
    expect(b.line(/^PAGE4 /)).not.toBe('PAGE4 CAFEBABE');
    expect(Array.from(tag.page(4))).toEqual(before);
  }, 120_000);

  it('control: a tag on another channel is not in the reader field, the sketch gets no UID', () => {
    placeNtag({ channel: 'elsewhere' });
    const b = bench();
    expect(b.line(/^NO TAG/)).toBe('NO TAG');
    expect(b.out()).not.toContain('UID ');
  }, 120_000);

  it('unwired: SDA and SCL on no wire, the sketch finds no PN532 and the tag stays unpowered', () => {
    const tag: Ntag215 = placeNtag();
    const b = bench({ wired: false });
    expect(b.line(/^NO PN532/, 10000)).toBe('NO PN532');
    expect(b.out()).not.toContain('UID ');
    expect(tag.state).toBe('OFF');
    expect(b.notes).toEqual([]);
  }, 120_000);
});
