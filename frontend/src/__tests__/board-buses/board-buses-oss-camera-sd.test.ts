/**
 * (OSS camera boards: esp32-cam and esp32-s3-cam.) A board's OWN microSD slot on the QEMU lane (project board-buses-2026-09,
 * F4).
 *
 * The slot is a device of the bus fabric like a card on the canvas: it is on
 * the bus its clock pin is on, and it answers only while its own chip select
 * is low, which is what lets the board's panel and its card share the other
 * three wires. Until F4 the worker was handed the image in its start config
 * and served it from a Python card of its own, a third hand-kept copy of the
 * protocol; the slot now travels in the bus map and the portable model answers
 * beside the guest.
 *
 * Its own file because it registers an overlay board definition, and that
 * registry is module state for the whole run.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.stubGlobal('window', {
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
});
vi.stubGlobal('requestAnimationFrame', () => 0);
vi.stubGlobal('cancelAnimationFrame', () => {});
vi.stubGlobal('document', { getElementById: () => null });

class ScriptedSocket {
  static OPEN = 1;
  static last: ScriptedSocket | null = null;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e?: unknown) => void) | null = null;
  onerror: ((e?: unknown) => void) | null = null;
  sent: Array<{ type: string; data?: Record<string, unknown> }> = [];
  constructor(_url: string) {
    ScriptedSocket.last = this;
  }
  send(frame: string): void {
    this.sent.push(JSON.parse(frame));
  }
  close(): void {}
  open(): void {
    this.readyState = ScriptedSocket.OPEN;
    this.onopen?.();
  }
}
vi.stubGlobal('WebSocket', ScriptedSocket);

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useSimulatorStore, getBoardSimulator, getEsp32Bridge } from '../../store/useSimulatorStore';
import {
  busRegistry,
  createStoreNetResolver,
  primeBusChip,
  resetBusChipsForTest,
} from '../../simulation/buses';
import { registerProBoards } from '../../lib/proBoardRegistry';
void registerProBoards;

const WASM = readFileSync(resolve(process.cwd(), 'public/bus-chips/microsd.wasm'));

afterEach(() => {
  for (const b of [...useSimulatorStore.getState().boards]) {
    useSimulatorStore.getState().removeBoard?.(b.id);
  }
  useSimulatorStore.setState({ wires: [], components: [] } as never);
  busRegistry.clear();
  busRegistry.setResolver(createStoreNetResolver(() => useSimulatorStore.getState()));
  resetBusChipsForTest();
});

function board(kind: 'esp32-cam' | 'esp32-s3-cam') {
  const id = useSimulatorStore.getState().addBoard(kind, 0, 0);
  const bridge = getEsp32Bridge(id)!;
  bridge.connect();
  ScriptedSocket.last!.open();
  return { id, bridge, sim: getBoardSimulator(id) as { syncBuiltinSdCard?: () => void } };
}

describe('microSD slot of the OSS camera boards', () => {
  it('ESP32-CAM: the slot reaches the bus map on CLK 14 / CMD 15 / DAT0 2 with CS 13', () => {
    primeBusChip('microsd', new Uint8Array(WASM));
    const { id, bridge, sim } = board('esp32-cam');
    bridge.sdImageB64 = Buffer.from(new Uint8Array(1024).fill(7)).toString('base64');
    sim.syncBuiltinSdCard!();
    const map = busRegistry.remoteSpiMap(id);
    expect(map).toHaveLength(1);
    expect(map[0].owner).toBe(`builtin:${id}:sd`);
    expect(map[0].cs).toEqual({ kind: 'pin', gpio: 13, active_low: true });
    expect(map[0].model.pin_map).toEqual({ SCK: 14, DI: 15, DO: 2, CS: 13 });
  });

  it('ESP32-S3-CAM: SD_MMC only, nothing is put on an SPI bus', () => {
    primeBusChip('microsd', new Uint8Array(WASM));
    const { id, bridge, sim } = board('esp32-s3-cam');
    bridge.sdImageB64 = Buffer.from(new Uint8Array(1024).fill(7)).toString('base64');
    sim.syncBuiltinSdCard!();
    expect(busRegistry.remoteSpiMap(id)).toHaveLength(0);
  });
});
