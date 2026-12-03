/**
 * The PN532 IRQ pad in the tab: low while a frame is pending, high otherwise,
 * back to high on the host's read of the frame (never on a timer), put on the
 * board pin through the pin net.
 *
 * Unit level, on the bus. There is NO real AVR sketch here: a PN532 IRQ
 * fixture needs arduino-cli and the Adafruit library, and nobody has measured
 * whether an AVR sketch stalls on a missing IRQ the way the ESP32 TOOTA
 * firmware did (the tab's I2C is not wall-clock paced like QEMU, so the cost
 * on AVR may be sim time rather than seconds).
 *
 * Deliberately parallel to the worker's tests in
 * test/backend/unit/test_pn532_worker.py and test_i2c_slaves.py.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { VirtualPn532, hostPn532Irq } from '../simulation/parts/Pn532Part';
import { resetNfcAir } from '../simulation/nfc/nfcAir';
import { busRegistry } from '../simulation/buses';
import { PinManager } from '../simulation/PinManager';

beforeEach(() => resetNfcAir());
afterEach(() => {
  resetNfcAir();
  busRegistry.clear();
});

function frame(tfi: number, data: number[]): number[] {
  const body = [tfi, ...data];
  const sum = body.reduce((a, b) => a + b, 0) & 0xff;
  return [0x00, 0x00, 0xff, body.length, (0x100 - body.length) & 0xff, ...body, (0x100 - sum) & 0xff, 0x00];
}
function write(dev: VirtualPn532, bytes: number[]): void {
  dev.start(false);
  for (const b of bytes) dev.writeByte(b);
  dev.stop();
}
function read(dev: VirtualPn532, n: number): number[] {
  dev.start(true);
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(dev.readByte());
  dev.stop();
  return out;
}

const PIN = 16;
const GET_FIRMWARE = frame(0xd4, [0x02]);
const ACK = [0x00, 0x00, 0xff, 0x00, 0xff, 0x00];
const NACK = [0x00, 0x00, 0xff, 0xff, 0x00, 0x00];

function wired() {
  const dev = new VirtualPn532({ sourceId: 'reader' });
  const pm = new PinManager();
  const levels: boolean[] = [];
  const sim = {
    pinManager: pm,
    setPinState: (_pin: number, level: boolean) => {
      levels.push(level);
    },
  };
  const release = hostPn532Irq(dev, sim as never, PIN, 'reader');
  return { dev, levels, release };
}

describe('VirtualPn532.intPad', () => {
  it('is high with no frame, low with one, high again after the read', () => {
    const dev = new VirtualPn532({ sourceId: 'reader' });
    const seen: string[] = [];
    dev.onIntChange = () => seen.push(dev.intPad());
    expect(dev.intPad()).toBe('high');
    write(dev, GET_FIRMWARE);
    expect(dev.intPad()).toBe('low');                 // the ACK is waiting
    read(dev, 7);                                       // status byte and the ACK
    expect(dev.intPad()).toBe('low');                 // the response still waits
    read(dev, 13);                                      // status byte and the response
    expect(dev.intPad()).toBe('high');
    // push ACK, push response, ACK read, response read: the worker's sequence.
    expect(seen).toEqual(['low', 'low', 'low', 'high']);
  });

  it('stays low when the host only polls the status byte, and for a firmware that never reads', () => {
    const dev = new VirtualPn532({ sourceId: 'reader' });
    write(dev, GET_FIRMWARE);
    expect(read(dev, 1)).toEqual([0x01]);
    expect(dev.intPad()).toBe('low');
    for (let i = 0; i < 50; i++) write(dev, []);
    expect(dev.intPad()).toBe('low');
  });

  it('is never low with nothing to read: status 0x01 exactly when the pad is low', () => {
    const dev = new VirtualPn532({ sourceId: 'reader' });
    write(dev, GET_FIRMWARE);
    for (let i = 0; i < 3; i++) {
      const low = dev.intPad() === 'low';
      expect(read(dev, 1)[0]).toBe(low ? 0x01 : 0x00);
      if (low) read(dev, 14);
    }
    expect(dev.intPad()).toBe('high');
  });

  it('a host ACK drops what was pending, a NACK brings the last response back', () => {
    const dev = new VirtualPn532({ sourceId: 'reader' });
    write(dev, GET_FIRMWARE);
    write(dev, ACK);
    expect(dev.intPad()).toBe('high');
    write(dev, GET_FIRMWARE);
    read(dev, 7);
    read(dev, 14);
    expect(dev.intPad()).toBe('high');
    write(dev, NACK);
    expect(dev.intPad()).toBe('low');
  });

  it('a board reset empties the queue and lets the pad go high', () => {
    const dev = new VirtualPn532({ sourceId: 'reader' });
    write(dev, GET_FIRMWARE);
    dev.boardReset();
    expect(dev.intPad()).toBe('high');
  });
});

describe('hostPn532Irq: the pad on the board pin', () => {
  it('puts high at attach, low with a frame, high after the read, and lets go on release', () => {
    const { dev, levels, release } = wired();
    expect(levels.at(-1)).toBe(true);
    write(dev, GET_FIRMWARE);
    expect(levels.at(-1)).toBe(false);
    read(dev, 7);
    expect(levels.at(-1)).toBe(false);
    read(dev, 13);
    expect(levels.at(-1)).toBe(true);
    release();
    expect(dev.onIntChange).toBeNull();
    write(dev, GET_FIRMWARE);
    const before = levels.length;
    write(dev, ACK);
    expect(levels.length).toBe(before);              // a released pad is not driven
  });

  it('a firmware that never reads sees the line stuck low', () => {
    const { dev, levels } = wired();
    write(dev, GET_FIRMWARE);
    for (let i = 0; i < 20; i++) read(dev, 1);        // status-only polls
    expect(levels.at(-1)).toBe(false);
  });
});
