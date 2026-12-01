/**
 * The PN532 part under firmware that was compiled, not imitated: Adafruit_PN532
 * 1.3.4 on avr8js, the ATmega's TWI on the bus fabric, the part attached the
 * way the canvas attaches it. What is proved is what a user reads in the serial
 * monitor: the firmware version, the UID of a tag on the air, a page written
 * and read back. Fixture and rebuild command: fixtures/avr-adafruit-pn532.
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
import { loadBusVectors } from './helpers/busVectors';
import { placeTag } from './helpers/nfcTestTag';

const HEX = readFileSync(
  fileURLToPath(new URL('./fixtures/avr-adafruit-pn532/avr-adafruit-pn532.ino.hex', import.meta.url)),
  'utf-8',
);
const VECTORS = loadBusVectors('pn532.json') as unknown as {
  cards: Array<{ uid: string; atqa: string; sak: string; pages: string[] }>;
};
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
  if (opts.wired !== false) wireI2cPins(PART, { boardId: UNO, pin: SDA }, { boardId: UNO, pin: SCL });
  const el = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} };
  PartSimulationRegistry.get('pn532')!.attachEvents!(el as unknown as HTMLElement, sim as never, () => null, PART);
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
        const hit = out.split('\n').map((l) => l.trim()).find((l) => pattern.test(l));
        if (hit) return hit;
        if (cycles() >= limit) {
          throw new Error(`no line matching ${pattern} in ${withinMs} ms of guest time; printed ${JSON.stringify(out)}`);
        }
        for (let i = 0; i < 20_000; i++) sim.step();
      }
    },
  };
}

beforeEach(() => resetNfcAir());
afterEach(() => {
  for (const off of listeners.splice(0)) off();
  resetNfcAir();
  clearBench();
});

describe('Adafruit_PN532 on an Arduino Uno, compiled', () => {
  it('finds the chip: firmware 1.6, then SAMConfiguration', () => {
    const b = bench();
    expect(b.line(/^FW /)).toBe('FW 1.6');
    expect(b.line(/^READY/)).toBe('READY');
  }, 120_000);

  it('reads the UID of the tag on the air, writes page 4 and reads it back', () => {
    placeTag(VECTORS.cards[0]);
    const b = bench();
    expect(b.line(/^UID \w{14}$/)).toBe('UID ' + VECTORS.cards[0].uid);
    expect(b.line(/^WRITE /)).toBe('WRITE ok');
    expect(b.line(/^PAGE4 \w{8}$/)).toBe('PAGE4 CAFEBABE');
    expect(b.notes).toEqual([]);
  }, 120_000);

  it('control: with no tag in the field the sketch never gets a UID', () => {
    const b = bench();
    expect(b.line(/^NO TAG/)).toBe('NO TAG');
    expect(b.out()).not.toContain('UID ');
  }, 120_000);

  it('unwired: SDA and SCL on no wire, the sketch does not find a PN532 and no diagnostic is raised', () => {
    placeTag(VECTORS.cards[0]);
    const b = bench({ wired: false });
    expect(b.line(/^NO PN532/, 10000)).toBe('NO PN532');
    expect(b.out()).not.toContain('UID ');
    expect(b.notes).toEqual([]);
  }, 120_000);
});
