/**
 * host-camera.test.ts: the adapter that puts the OV2640 on the machine the user
 * is sitting at (simulation/camera/hostCamera.ts), the seam that pushes its
 * frames to the board (simulation/ov2640/Ov2640Camera.ts) and the CAM / FILE
 * buttons on the element.
 *
 * Nothing here touches a real camera: getUserMedia, the video element and the
 * canvases are fakes that record what they were handed, so a test can say "the
 * frame the guest receives is the sensor's size and under the byte budget"
 * without a webcam. The last describe uses jsdom for the buttons, because a
 * click is the only way a browser lets a camera start.
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import {
  HostCamera,
  browserCameraEnv,
  clampFrameSize,
  hostCameraLabel,
  OV2640_MAX_FRAME_BYTES,
  type CameraCanvas,
  type HostCameraEnv,
} from '../simulation/camera/hostCamera';
import {
  attachOv2640Camera,
  injectFrame,
  sensorFrameSize,
  OV2640_MAX_FRAME_BYTES as SEAM_BOUND,
} from '../simulation/ov2640/Ov2640Camera';
import { Ov2640, BANK_SEL } from '../simulation/ov2640/Ov2640Model';

// ── Fakes ────────────────────────────────────────────────────────────────────

/** A canvas near enough: it records its size, the draws and the qualities tried. */
class FakeCanvas implements CameraCanvas {
  readonly width: number;
  readonly height: number;
  readonly source: unknown;
  draws: Array<{ src: unknown; w: number; h: number }> = [];
  qualities: number[] = [];

  /** Bytes the fake encoder produces for a size and quality (QVGA q0.6 = 11.5 kB). */
  static bytesAt = (w: number, h: number, q: number): number => Math.round(w * h * q * 0.25);

  constructor(w: number, h: number) {
    this.width = w;
    this.height = h;
    this.source = this;
  }

  drawImage(src: unknown, _x: number, _y: number, dw: number, dh: number): void {
    this.draws.push({ src, w: dw, h: dh });
  }

  async encodeJpeg(quality: number): Promise<Uint8Array | null> {
    this.qualities.push(quality);
    return new Uint8Array(FakeCanvas.bytesAt(this.width, this.height, quality));
  }
}

interface FakeVideo {
  readyState: number;
  srcObject: unknown;
  play: () => Promise<void>;
  pause: () => void;
}

function fakeStream() {
  const track = {
    stopped: false,
    stop() {
      this.stopped = true;
    },
  };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  return { stream, track };
}

function fakeEnv(over: Partial<HostCameraEnv> = {}) {
  const canvases: FakeCanvas[] = [];
  const videos: FakeVideo[] = [];
  const { stream, track } = fakeStream();
  const gum = vi.fn(async () => stream);
  const env: HostCameraEnv = {
    getUserMedia: gum,
    createVideo: () => {
      const video: FakeVideo = {
        readyState: 2,
        srcObject: null,
        play: async () => {},
        pause: () => {},
      };
      videos.push(video);
      return video as unknown as HTMLVideoElement;
    },
    createCanvas: (w, h) => {
      const canvas = new FakeCanvas(w, h);
      canvases.push(canvas);
      return canvas;
    },
    decodeImage: async () => ({ kind: 'image' }),
    ...over,
  };
  return { env, canvases, videos, gum, track, stream };
}

/** A canvas element, near enough: props plus the events the part listens for. */
function emitter() {
  const listeners = new Map<string, Set<(e: Event) => void>>();
  const el = {
    addEventListener(type: string, cb: (e: Event) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    },
    removeEventListener(type: string, cb: (e: Event) => void) {
      listeners.get(type)?.delete(cb);
    },
    dispatchEvent(e: Event) {
      listeners.get(e.type)?.forEach((cb) => cb(e));
      return true;
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
    /** What the part reports to the element's buttons. */
    shown: [] as Array<{ state: string; label: string; mode: string }>,
    setHostCamera(state: string, label: string, mode = 'webcam') {
      this.shown.push({ state, label, mode });
    },
  };
  return el;
}

function makeSink() {
  const sent: Array<{ n: number; w: number; h: number }> = [];
  const calls: string[] = [];
  const sink = {
    sendCameraAttach() {
      calls.push('attach');
    },
    sendCameraDetach() {
      calls.push('detach');
    },
    sendCameraFrame(b: ArrayBuffer | Uint8Array, w?: number, h?: number) {
      const bytes = b instanceof Uint8Array ? b : new Uint8Array(b);
      sent.push({ n: bytes.byteLength, w: w!, h: h! });
    },
  };
  return { sink, sent, calls };
}

function wr(device: Ov2640, reg: number, value: number): void {
  device.start(false);
  device.writeByte(reg);
  device.writeByte(value);
  device.stop();
}

// ── The adapter ──────────────────────────────────────────────────────────────

describe('HostCamera', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is off until the user turns it on, and asks for the sensor size', async () => {
    const { env, gum } = fakeEnv();
    const cam = new HostCamera({ size: () => ({ width: 640, height: 480 }), env });
    expect(cam.state).toBe('off');
    expect(await cam.grab()).toBeNull();
    expect(gum).not.toHaveBeenCalled();
    expect(await cam.enable()).toBe(true);
    expect(cam.state).toBe('on');
    expect(gum).toHaveBeenCalledWith({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 10 } },
      audio: false,
    });
  });

  it('encodes one frame at the resolution the guest programmed', async () => {
    const { env } = fakeEnv();
    const cam = new HostCamera({ size: () => ({ width: 640, height: 480 }), env });
    await cam.enable();
    const frame = await cam.grab();
    expect(frame).not.toBeNull();
    expect([frame!.width, frame!.height]).toEqual([640, 480]);
    expect(frame!.jpeg.byteLength).toBeGreaterThan(0);
    expect(frame!.jpeg.byteLength).toBeLessThanOrEqual(OV2640_MAX_FRAME_BYTES);
    // 640x480 at q0.6 is 46 kB: the ladder stops at the first quality that fits.
    expect(frame!.quality).toBe(0.2);
    expect(frame!.downscaled).toBe(false);
    expect(cam.frames).toBe(1);
    expect(cam.lastBytes).toBe(frame!.jpeg.byteLength);
  });

  it('follows the sensor when a driver changes its output size', async () => {
    const { env } = fakeEnv();
    let size = { width: 320, height: 240 };
    const cam = new HostCamera({ size: () => size, env });
    await cam.enable();
    expect((await cam.grab())!.width).toBe(320);
    size = { width: 800, height: 600 };
    const frame = await cam.grab();
    expect([frame!.width, frame!.height]).toEqual([800, 600]);
  });

  it('downscales when even the lowest quality is over the budget', async () => {
    const { env } = fakeEnv();
    const cam = new HostCamera({ size: () => ({ width: 640, height: 480 }), maxBytes: 2000, env });
    await cam.enable();
    const frame = await cam.grab();
    expect(frame).not.toBeNull();
    expect(frame!.downscaled).toBe(true);
    expect([frame!.width, frame!.height]).toEqual([320, 240]);
    expect(frame!.jpeg.byteLength).toBeLessThanOrEqual(2000);
  });

  it('drops a frame it cannot make fit rather than truncating it', async () => {
    const { env } = fakeEnv();
    const cam = new HostCamera({ size: () => ({ width: 320, height: 240 }), maxBytes: 8, env });
    await cam.enable();
    expect(await cam.grab()).toBeNull();
    expect(cam.frames).toBe(0);
  });

  it('a test image stands in for the webcam', async () => {
    const { env, track } = fakeEnv();
    const cam = new HostCamera({ size: () => ({ width: 320, height: 240 }), env });
    await cam.enable();
    expect(await cam.setFile({ size: 1 } as Blob)).toBe(true);
    expect(cam.mode).toBe('file');
    expect(cam.state).toBe('on');
    expect(track.stopped).toBe(true); // the webcam is released
    const frame = await cam.grab();
    expect([frame!.width, frame!.height]).toEqual([320, 240]);
  });

  it('reports a browser that refuses the camera', async () => {
    const denied = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    const { env } = fakeEnv({ getUserMedia: async () => Promise.reject(denied) });
    const cam = new HostCamera({ size: () => ({ width: 320, height: 240 }), env });
    expect(await cam.enable()).toBe(false);
    expect(cam.state).toBe('error');
    expect(cam.reason).toBe('camera-denied');
  });

  it('says so when the browser has no camera at all', async () => {
    const cam = new HostCamera({
      size: () => ({ width: 320, height: 240 }),
      env: { ...fakeEnv().env, getUserMedia: null },
    });
    expect(await cam.enable()).toBe(false);
    expect(cam.reason).toBe('no-camera');
  });

  it('stops the stream on disable', async () => {
    const { env, track } = fakeEnv();
    const cam = new HostCamera({ size: () => ({ width: 320, height: 240 }), env });
    await cam.enable();
    cam.disable();
    expect(track.stopped).toBe(true);
    expect(cam.state).toBe('off');
    expect(await cam.grab()).toBeNull();
  });

  it('holds the frame size inside what the sensor and the walker can do', () => {
    expect(clampFrameSize({ width: 0, height: 0 })).toEqual({ width: 32, height: 32 });
    expect(clampFrameSize({ width: 4000, height: 3000 })).toEqual({ width: 1600, height: 1200 });
    expect(clampFrameSize({ width: 320, height: 240 })).toEqual({ width: 320, height: 240 });
  });

  it('labels the switch the way the element shows it', () => {
    expect(hostCameraLabel('off', 'webcam')).toBe('CAM');
    expect(hostCameraLabel('on', 'webcam')).toBe('CAM');
    expect(hostCameraLabel('on', 'file')).toBe('FILE');
    expect(hostCameraLabel('starting', 'webcam')).toBe('...');
    expect(hostCameraLabel('error', 'webcam')).toBe('ERR');
  });

  it('offers nothing when the browser offers nothing', () => {
    const env = browserCameraEnv();
    expect(env.getUserMedia).toBeNull();
    expect(env.createVideo).toBeNull();
    expect(env.createCanvas).toBeNull();
  });

  it('takes the browser camera this machine does offer', async () => {
    const gum = vi.fn(async () => fakeStream().stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: gum } });
    const env = browserCameraEnv();
    expect(env.getUserMedia).not.toBeNull();
    await env.getUserMedia!({ video: true });
    expect(gum).toHaveBeenCalledWith({ video: true });
  });
});

// ── The seam to the board ────────────────────────────────────────────────────

describe('the OV2640 seam', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads the sensor size the guest programmed (ZMOW/ZMOH/ZMHH)', () => {
    const device = new Ov2640();
    expect(sensorFrameSize(device)).toEqual({ width: 352, height: 288 });
    wr(device, BANK_SEL, 0);
    wr(device, 0x5a, 0xa0); // ZMOW 160 -> 640
    wr(device, 0x5b, 0x78); // ZMOH 120 -> 480
    expect(sensorFrameSize(device)).toEqual({ width: 640, height: 480 });
  });

  it('refuses a frame over the guest buffer bound', () => {
    const device = new Ov2640();
    const { sink, sent } = makeSink();
    expect(injectFrame(device, sink, new Uint8Array(SEAM_BOUND + 1))).toBe(false);
    expect(sent).toHaveLength(0);
    expect(SEAM_BOUND).toBe(OV2640_MAX_FRAME_BYTES);
  });

  it('the CAM button starts the webcam, frames reach the board at the sensor size, and it stops', async () => {
    const device = new Ov2640();
    wr(device, BANK_SEL, 0);
    wr(device, 0x5a, 0xa0);
    wr(device, 0x5b, 0x78);
    const { env } = fakeEnv();
    const { sink, sent, calls } = makeSink();
    const element = emitter();
    const states: string[] = [];
    const cam = attachOv2640Camera('ov2640-1', device, sink, {
      env,
      fps: 50,
      element: element as unknown as HTMLElement,
      onState: (state) => states.push(state),
    });
    // The part tells the element what to show before anything is clicked.
    expect(states).toEqual(['off']);
    expect(element.shown[0]).toEqual({ state: 'off', label: 'CAM', mode: 'webcam' });

    element.dispatchEvent(new Event('host-camera-toggle'));
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0));
    expect(calls[0]).toBe('attach');
    expect([sent[0].w, sent[0].h]).toEqual([640, 480]);
    expect(sent[0].n).toBeLessThanOrEqual(OV2640_MAX_FRAME_BYTES);
    expect(device.frame).not.toBeNull();
    expect(element.shown.at(-1)).toEqual({ state: 'on', label: 'CAM', mode: 'webcam' });

    element.dispatchEvent(new Event('host-camera-toggle'));
    await vi.waitFor(() => expect(calls).toContain('detach'));
    expect(cam.state).toBe('off');
    expect(device.frame).toBeNull();
    cam.dispose();
    expect(element.listenerCount('host-camera-toggle')).toBe(0);
  });

  it('the FILE button feeds a still image through the same path', async () => {
    const device = new Ov2640();
    const { env } = fakeEnv();
    const { sink, sent, calls } = makeSink();
    const element = emitter();
    const cam = attachOv2640Camera('ov2640-2', device, sink, {
      env,
      fps: 50,
      element: element as unknown as HTMLElement,
    });
    element.dispatchEvent(
      new CustomEvent('host-camera-file', { detail: { file: { size: 1 } as Blob } }) as Event,
    );
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0));
    expect(calls[0]).toBe('attach');
    expect(cam.mode).toBe('file');
    expect(element.shown.at(-1)?.mode).toBe('file');
    expect([sent[0].w, sent[0].h]).toEqual([352, 288]); // the sensor's power-on size
    cam.dispose();
  });

  it('a board without a camera sink still gets the frame in the part', async () => {
    const device = new Ov2640();
    const { env } = fakeEnv();
    const element = emitter();
    const cam = attachOv2640Camera('ov2640-3', device, null, {
      env,
      fps: 50,
      element: element as unknown as HTMLElement,
    });
    await cam.toggle();
    await vi.waitFor(() => expect(device.frame).not.toBeNull());
    expect(cam.state).toBe('on');
    cam.dispose();
  });
});

// ── The buttons ──────────────────────────────────────────────────────────────

describe('the OV2640 element owns the switch', () => {
  let window: Record<string, unknown>;

  beforeAll(async () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
    window = dom.window as unknown as Record<string, unknown>;
    for (const k of [
      'document',
      'window',
      'HTMLElement',
      'Element',
      'Node',
      'customElements',
      'CustomEvent',
      'Event',
      'File',
    ]) {
      (globalThis as Record<string, unknown>)[k] = window[k];
    }
    await import('../components/velxio-components/Ov2640Element');
  });

  const mount = () => {
    const el = (window.document as Document).createElement('velxio-ov2640') as HTMLElement;
    (window.document as Document).body.appendChild(el);
    (el as unknown as { connectedCallback?: () => void }).connectedCallback?.();
    return el;
  };
  const query = (el: HTMLElement, sel: string) =>
    el.shadowRoot!.querySelector(sel) as HTMLElement | null;

  it('hides the camera row until a host camera is attached', () => {
    const el = mount();
    const row = query(el, '[data-cam-row]');
    expect(row).not.toBeNull();
    expect(row!.hidden).toBe(true);
    expect(query(el, '[data-cam]')!.textContent).toBe('CAM');
  });

  it('a click on CAM asks the part to start, and FILE carries the picked image', () => {
    const el = mount() as HTMLElement & {
      setHostCamera: (s: string, l: string, m?: string) => void;
    };
    el.setHostCamera('off', 'CAM');
    const row = query(el, '[data-cam-row]');
    expect(row!.hidden).toBe(false);
    const heard = vi.fn();
    el.addEventListener('host-camera-toggle', heard);
    el.addEventListener('host-camera-file', heard);
    query(el, '[data-cam]')!.dispatchEvent(new (window.Event as typeof Event)('click'));
    const input = query(el, '[data-file]') as HTMLInputElement;
    expect(input.getAttribute('accept')).toBe('image/*');
    const file = new (window.File as typeof File)(['x'], 'frame.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new (window.Event as typeof Event)('change'));
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('a re-render keeps the buttons showing what the part reported', () => {
    const el = mount() as HTMLElement & {
      setHostCamera: (s: string, l: string, m?: string) => void;
      connectedCallback?: () => void;
    };
    el.setHostCamera('on', 'CAM', 'webcam');
    el.connectedCallback?.();
    expect(query(el, '[data-cam-row]')!.hidden).toBe(false);
    expect(query(el, '[data-cam]')!.getAttribute('data-state')).toBe('on');
  });

  it('shows which source is live and when the browser refused', () => {
    const el = mount() as HTMLElement & {
      setHostCamera: (s: string, l: string, m?: string) => void;
    };
    const cam = () => query(el, '[data-cam]')!;
    const file = () => query(el, '[data-mode=file]')!;
    el.setHostCamera('on', 'CAM', 'webcam');
    expect(cam().getAttribute('data-state')).toBe('on');
    expect(file().getAttribute('data-state')).toBe('off');
    el.setHostCamera('on', 'FILE', 'file');
    expect(cam().getAttribute('data-state')).toBe('off');
    expect(file().getAttribute('data-state')).toBe('on');
    el.setHostCamera('error', 'ERR', 'webcam');
    expect(cam().textContent).toBe('ERR');
    expect(cam().getAttribute('data-state')).toBe('error');
    expect(cam().getAttribute('title')).toMatch(/blocked/i);
  });
});
