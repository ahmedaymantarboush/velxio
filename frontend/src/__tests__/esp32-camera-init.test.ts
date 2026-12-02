// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';

class MockWebSocket {
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static last: MockWebSocket | null = null;
  readyState = MockWebSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  constructor(_url: string) {
    MockWebSocket.last = this;
  }
  send(d: string) {
    this.sent.push(d);
  }
  close() {}
}
vi.stubGlobal('WebSocket', MockWebSocket);

import { Esp32Bridge } from '../simulation/Esp32Bridge';

function connected(): Esp32Bridge {
  const b = new Esp32Bridge('esp32-s3-cam', 'esp32-s3-cam');
  b.connect();
  MockWebSocket.last!.onopen?.();
  return b;
}
const say = (event: string) =>
  MockWebSocket.last!.onmessage?.({ data: JSON.stringify({ type: 'system', data: { event } }) });

describe('Esp32Bridge camera init', () => {
  it('a run alone does not initialise the camera or call listeners', () => {
    const b = connected();
    const cb = vi.fn();
    b.subscribeCameraInit(cb);
    say('booted');
    expect(b.cameraInitialised).toBe(false);
    expect(cb).not.toHaveBeenCalled();
  });

  it('camera_init from the worker fires listeners once', () => {
    const b = connected();
    const cb = vi.fn();
    b.subscribeCameraInit(cb);
    say('camera_init');
    say('camera_init');
    expect(b.cameraInitialised).toBe(true);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('a late subscriber is called straight away; a new start resets the flag', () => {
    const b = connected();
    say('camera_init');
    const cb = vi.fn();
    b.subscribeCameraInit(cb);
    expect(cb).toHaveBeenCalledTimes(1);
    (b as any).startSensors();
    expect(b.cameraInitialised).toBe(false);
  });
});
