/**
 * SH1106 on a QEMU board (ESP32-S3): the tab's half of the twin. The worker's
 * I2CWriteSink (test/backend/unit/test_sh1106_write_sink.py) ACKs and echoes;
 * the part files an `i2c-write-sink` record at the right address and draws
 * from the echo. The worker is a recording stand-in here, the stream is the
 * one Adafruit_SH1106G sends.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.stubGlobal('window', { setTimeout, clearTimeout });
vi.stubGlobal('requestAnimationFrame', undefined);

import { useSimulatorStore, i2cSensorAddress } from '../../store/useSimulatorStore';
import { PartSimulationRegistry } from '../../simulation/parts/PartSimulationRegistry';
import '../../simulation/parts';
import { i2cPartWorkerPin } from '../../simulation/parts/i2cPart';

type Listener = (data: number[]) => void;

function fakeWorkerBoard() {
  const records: Array<{ type: string; pin: number; props: Record<string, unknown> }> = [];
  const listeners = new Map<string, { addr: number; fn: Listener }>();
  const sim = {
    registerSensor: (type: string, pin: number, props: Record<string, unknown>) => {
      records.push({ type, pin, props });
      return true;
    },
    unregisterSensor: (pin: number) => {
      const i = records.findIndex((r) => r.pin === pin);
      if (i >= 0) records.splice(i, 1);
    },
    updateSensor: () => {},
    addI2CTransactionListener: (addr: number, fn: Listener, owner = '') => listeners.set(owner, { addr, fn }),
    removeI2CTransactionListener: (_addr: number, owner = '') => listeners.delete(owner),
    pinManager: {},
  };
  /** What the worker emits for one Wire transaction. */
  const echo = (owner: string, ...data: number[]) => listeners.get(owner)?.fn(data);
  return { sim, records, listeners, echo };
}

function oled(id: string) {
  return {
    id,
    imageData: { width: 128, height: 64, data: new Uint8ClampedArray(128 * 64 * 4) },
    redraw: () => {},
  };
}
const litCount = (el: ReturnType<typeof oled>) => {
  let n = 0;
  for (let i = 0; i < 128 * 64; i++) if (el.imageData.data[i * 4] !== 0) n++;
  return n;
};

const cleanups: Array<() => void> = [];
beforeEach(() => useSimulatorStore.setState({ components: [], wires: [] } as never));
afterEach(() => {
  cleanups.splice(0).forEach((c) => c());
  useSimulatorStore.setState({ components: [], wires: [] } as never);
});

function mount(id: string, properties: Record<string, unknown> = {}) {
  const board = fakeWorkerBoard();
  const el = oled(id);
  useSimulatorStore.getState().setComponents([{ id, metadataId: 'sh1106', x: 0, y: 0, properties }] as never);
  const cleanup = PartSimulationRegistry.get('sh1106')!.attachEvents!(el as never, board.sim as never, () => null, id);
  cleanups.push(() => cleanup?.());
  return { ...board, el, cleanup };
}

describe('SH1106 on a QEMU board', () => {
  it('files an i2c-write-sink record at 0x3C under its own slot and owner', () => {
    const b = mount('oled1');
    expect(b.records).toEqual([
      { type: 'i2c-write-sink', pin: i2cPartWorkerPin('oled1'), props: { addr: 0x3c, owner: 'oled1' } },
    ]);
  });

  it('the store files the same address before the board starts: 0x3D for SA0 high, 0x3C for anything the chip cannot be strapped to', () => {
    expect(i2cSensorAddress('sh1106', {})).toBe(0x3c);
    expect(i2cSensorAddress('sh1106', { i2cAddress: '0x3d' })).toBe(0x3d);
    expect(i2cSensorAddress('sh1106', { i2cAddress: '0x50' })).toBe(0x3c);
    const b = mount('oled2', { i2cAddress: '0x3d' });
    expect(b.records[0].props.addr).toBe(0x3d);
  });

  it('draws from the echoed write phases: a column of 8 pixels at the first glass column', () => {
    const b = mount('oled3');
    const send = (...d: number[]) => b.echo('oled3', ...d);
    // 0xAD takes a parameter: 0xAD then 0x8B go as two commands behind
    // separate control bytes, as Adafruit_SH110X sends them.
    for (const c of [0xae, 0xad, 0x8b, 0xa1, 0xc8, 0xaf]) send(0x00, c);
    send(0x00, 0xb0);
    send(0x00, 0x02); // the 2 column offset
    send(0x00, 0x10);
    send(0x40, 0xff);
    expect(litCount(b.el)).toBe(8);
    expect(b.el.imageData.data[0]).not.toBe(0); // glass (0, 0): column 2, bit 0
  });

  it('leaving the canvas takes the record and the listener with it', () => {
    const b = mount('oled4');
    b.cleanup();
    expect(b.records).toEqual([]);
    expect(b.listeners.size).toBe(0);
  });
});
