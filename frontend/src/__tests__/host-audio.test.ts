/**
 * host-audio.test.ts: the two adapters that put the I2S audio parts on the
 * machine the user is sitting at (simulation/audio/hostAudio.ts), plus the
 * wiring that connects them to the MAX98357A and INMP441 parts and to the
 * buttons on their elements.
 *
 * Nothing here touches a real device: the AudioContext, the microphone and
 * the decoder are fakes that record what they were handed, so a test can say
 * "the block the amplifier decoded is the block the speaker scheduled" without
 * a sound card. The last describe uses jsdom for the buttons, because a click
 * is the only way a browser lets either adapter start.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import {
  HostMic,
  HostSpeaker,
  browserHostEnv,
  hostStateLabel,
  MIC_FULL_SCALE,
  type HostAudioEnv,
} from '../simulation/audio/hostAudio';
import { PartSimulationRegistry } from '../simulation/parts/PartSimulationRegistry';
import {
  feedSink,
  pullSource,
  resetI2sSyntheticForTest,
  type I2sFrame,
} from '../simulation/parts/i2sSynthetic';
import { INMP441_FULL_SCALE, ampFullScaleVolts } from '../simulation/parts/AudioParts';

// ── Fakes ────────────────────────────────────────────────────────────────────

interface Scheduled {
  data: Float32Array;
  rate: number;
  at: number;
}

class FakeAudioContext {
  state: string = 'running';
  currentTime = 0;
  sampleRate = 48000;
  destination = { name: 'destination' };
  scheduled: Scheduled[] = [];
  started = 0;
  closed = false;
  resume = vi.fn(async () => {});
  close = vi.fn(async () => {
    this.closed = true;
    this.state = 'closed';
  });
  createBuffer(_channels: number, length: number, rate: number) {
    const data = new Float32Array(length);
    return {
      length,
      sampleRate: rate,
      copyToChannel: (src: Float32Array) => data.set(src),
      getChannelData: () => data,
    };
  }
  createBufferSource() {
    const scheduled = this.scheduled;
    const source = {
      buffer: null as unknown as { getChannelData: () => Float32Array; sampleRate: number },
      connect: () => {},
      start: (at: number) => {
        scheduled.push({
          data: source.buffer.getChannelData(),
          rate: source.buffer.sampleRate,
          at,
        });
      },
    };
    return source;
  }
  createMediaStreamSource() {
    return { connect: () => {}, disconnect: () => {} };
  }
  createScriptProcessor() {
    const node = {
      onaudioprocess: null as ((e: unknown) => void) | null,
      connect: () => {},
      disconnect: () => {},
    };
    this.processors.push(node);
    return node;
  }
  createGain() {
    return { gain: { value: 1 }, connect: () => {} };
  }
  decodeAudioData = vi.fn(async (_bytes: ArrayBuffer) => ({
    sampleRate: 8000,
    getChannelData: () => Float32Array.from({ length: 8 }, (_, i) => i / 8),
  }));
  processors: Array<{ onaudioprocess: ((e: unknown) => void) | null }> = [];
}

/** A stream whose tracks record that they were stopped. */
function fakeStream() {
  const track = { stopped: false, stop() { this.stopped = true; } };
  return { stream: { getTracks: () => [track] }, track } as unknown as {
    stream: MediaStream;
    track: { stopped: boolean };
  };
}

const env = (ctx: FakeAudioContext | null, stream?: MediaStream): HostAudioEnv => ({
  audioContext: ctx ? () => ctx as unknown as AudioContext : null,
  getUserMedia: stream ? async () => stream : null,
});

/** A frame the way the broker hands one to the amplifier. */
const frame = (amplitude: number, n = 256, rate = 16000): I2sFrame => {
  const left = new Int32Array(n);
  const right = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * i) / 32) * amplitude * 0x7fffff);
    left[i] = v;
    right[i] = v;
  }
  return { sampleRate: rate, bits: 24, channels: 2, left, right };
};

// ── Speaker ──────────────────────────────────────────────────────────────────

describe('HostSpeaker', () => {
  it('is inert until it is switched on', async () => {
    const ctx = new FakeAudioContext();
    const spk = new HostSpeaker(env(ctx));
    expect(spk.state).toBe('off');
    expect(spk.push(new Float32Array(64), 16000)).toBe(false);
    expect(ctx.scheduled).toHaveLength(0);
    expect(await spk.enable()).toBe(true);
    expect(spk.state).toBe('on');
    expect(spk.push(new Float32Array(64), 16000)).toBe(true);
    expect(ctx.scheduled).toHaveLength(1);
  });

  it('plays the amplifier output as it stands, one value per frame', async () => {
    const ctx = new FakeAudioContext();
    const spk = new HostSpeaker(env(ctx));
    await spk.enable();
    const volts = Float32Array.from([0, 0.5, -1.25, 2]);
    expect(spk.push(volts, 16000)).toBe(true);
    const [block] = ctx.scheduled;
    expect(block.rate).toBe(16000);
    expect(Array.from(block.data)).toEqual([0, 0.5, -1.25, 2]);
    expect(spk.stats).toEqual({ blocks: 1, dropped: 0 });
  });

  it('queues blocks back to back with a lead, and re-anchors after a gap', async () => {
    const ctx = new FakeAudioContext();
    const spk = new HostSpeaker(env(ctx));
    await spk.enable();
    const block = new Float32Array(1600); // 100 ms at 16 kHz
    spk.push(block, 16000);
    spk.push(block, 16000);
    expect(ctx.scheduled[0].at).toBeCloseTo(0.06, 6);
    expect(ctx.scheduled[1].at).toBeCloseTo(0.16, 6);
    // The simulation stalls for a second: the next block starts from now again
    // rather than piling up behind the old queue.
    ctx.currentTime = 1.5;
    spk.push(block, 16000);
    expect(ctx.scheduled[2].at).toBeCloseTo(1.56, 6);
  });

  it('drops a block that arrives with more than half a second already queued', async () => {
    const ctx = new FakeAudioContext();
    const spk = new HostSpeaker(env(ctx));
    await spk.enable();
    const block = new Float32Array(1600);
    for (let i = 0; i < 4; i++) spk.push(block, 16000); // 400 ms queued
    expect(spk.stats.dropped).toBe(0);
    spk.push(block, 16000); // 500 ms: still allowed
    expect(spk.stats.dropped).toBe(0);
    spk.push(block, 16000); // would be 600 ms: dropped
    expect(spk.stats.dropped).toBe(1);
    expect(spk.stats.blocks).toBe(5);
  });

  it('reports a browser that has no AudioContext instead of throwing', async () => {
    const spk = new HostSpeaker(env(null));
    expect(await spk.enable()).toBe(false);
    expect(spk.state).toBe('error');
    expect(spk.reason).toBe('no-audio-context');
  });

  it('closes the context on disable and refuses further blocks', async () => {
    const ctx = new FakeAudioContext();
    const spk = new HostSpeaker(env(ctx));
    await spk.enable();
    spk.disable();
    expect(ctx.closed).toBe(true);
    expect(spk.state).toBe('off');
    expect(spk.push(new Float32Array(16), 16000)).toBe(false);
  });

  it('resumes a context the browser handed over suspended', async () => {
    const ctx = new FakeAudioContext();
    ctx.state = 'suspended';
    const spk = new HostSpeaker(env(ctx));
    await spk.enable();
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    expect(spk.state).toBe('on');
  });
});

// ── Microphone ───────────────────────────────────────────────────────────────

describe('HostMic', () => {
  it('is off until enabled and returns nothing then', async () => {
    const ctx = new FakeAudioContext();
    const mic = new HostMic(env(ctx, fakeStream().stream));
    expect(mic.state).toBe('off');
    expect(mic.read(128, 16000)).toBeNull();
    expect(await mic.enable()).toBe(true);
    expect(mic.state).toBe('on');
  });

  it('takes the machine microphone as the capsule signal', async () => {
    const ctx = new FakeAudioContext();
    const { stream } = fakeStream();
    const mic = new HostMic(env(ctx, stream));
    await mic.enable();
    // The ScriptProcessor is what delivers host audio; feed it a constant.
    const proc = ctx.processors[0];
    proc.onaudioprocess!({
      inputBuffer: { getChannelData: () => Float32Array.from({ length: 1024 }, () => 0.5) },
    });
    const out = mic.read(256, 48000)!;
    expect(out).not.toBeNull();
    expect(out).toHaveLength(256);
    expect(out[0]).toBeCloseTo(0.5, 6);
    expect(out[255]).toBeCloseTo(0.5, 6);
    // Frames already handed out are consumed, not repeated forever.
    expect(mic.read(256, 48000)![0]).toBeCloseTo(0.5, 6);
  });

  it('reads nothing before the browser has delivered a buffer', async () => {
    const ctx = new FakeAudioContext();
    const mic = new HostMic(env(ctx, fakeStream().stream));
    await mic.enable();
    expect(mic.read(128, 48000)).toBeNull();
  });

  it('resamples the host rate to the bus rate', async () => {
    const ctx = new FakeAudioContext();
    ctx.sampleRate = 48000;
    const mic = new HostMic(env(ctx, fakeStream().stream));
    await mic.enable();
    const ramp = Float32Array.from({ length: 1024 }, (_, i) => i / 1024);
    ctx.processors[0].onaudioprocess!({ inputBuffer: { getChannelData: () => ramp } });
    const out = mic.read(480, 16000)!; // one third of the source rate
    expect(out).toHaveLength(480);
    // A third of the samples cover the same span, so the ramp climbs faster.
    expect(out[0]).toBeCloseTo(ramp[0], 6);
    expect(out[100]).toBeGreaterThan(ramp[100]);
  });

  it('a tone stands in for the microphone, at the level it was set to', async () => {
    const mic = new HostMic(env(null));
    mic.setMode('tone');
    mic.setTone(1000, 0.5);
    expect(await mic.enable()).toBe(true);
    expect(mic.state).toBe('on');
    const out = mic.read(4800, 48000)!;
    let sumSq = 0;
    for (const v of out) sumSq += v * v;
    expect(Math.sqrt(sumSq / out.length)).toBeCloseTo(0.5 / Math.SQRT2, 2);
    // 1000 Hz over 48 samples is one period.
    expect(out[0]).toBeCloseTo(0, 3);
    expect(out[12]).toBeGreaterThan(0.49);
    expect(out[36]).toBeLessThan(-0.49);
  });

  it('a decoded file loops as the capsule signal', async () => {
    const ctx = new FakeAudioContext();
    const mic = new HostMic(env(ctx));
    const blob = { arrayBuffer: async () => new ArrayBuffer(8) } as Blob;
    expect(await mic.setFile(blob)).toBe(true);
    expect(mic.mode).toBe('file');
    expect(mic.state).toBe('on');
    const out = mic.read(16, 8000)!;
    expect(out[0]).toBeCloseTo(0, 6);
    expect(out[7]).toBeCloseTo(7 / 8, 6);
    expect(out[8]).toBeCloseTo(0, 6); // wrapped round to the start
  });

  it('reports a browser that refuses the microphone', async () => {
    const mic = new HostMic(env(null));
    expect(await mic.enable()).toBe(false);
    expect(mic.state).toBe('error');
    expect(mic.reason).toBe('no-microphone');
  });

  it('stops the stream and the processor on disable', async () => {
    const ctx = new FakeAudioContext();
    const { stream, track } = fakeStream();
    const mic = new HostMic(env(ctx, stream));
    await mic.enable();
    mic.disable();
    expect(track.stopped).toBe(true);
    expect(ctx.closed).toBe(true);
    expect(mic.state).toBe('off');
    expect(mic.read(64, 16000)).toBeNull();
  });
});

describe('hostStateLabel', () => {
  it('says which source is live and when something went wrong', () => {
    expect(hostStateLabel('speaker', 'off')).toBe('SPK');
    expect(hostStateLabel('speaker', 'on')).toBe('SPK');
    expect(hostStateLabel('speaker', 'starting')).toBe('...');
    expect(hostStateLabel('speaker', 'error')).toBe('ERR');
    expect(hostStateLabel('mic', 'off')).toBe('MIC');
    expect(hostStateLabel('mic', 'on', 'mic')).toBe('MIC');
    expect(hostStateLabel('mic', 'on', 'tone')).toBe('TONE');
    expect(hostStateLabel('mic', 'on', 'file')).toBe('FILE');
  });
});

describe('browserHostEnv', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('offers nothing when the globals are missing', () => {
    const e = browserHostEnv();
    expect(e.audioContext).toBeNull();
    expect(e.getUserMedia).toBeNull();
  });
  it('wraps the constructor and getUserMedia this browser does offer', async () => {
    class Ctor extends FakeAudioContext {}
    vi.stubGlobal('AudioContext', Ctor);
    const gum = vi.fn(async () => fakeStream().stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: gum } });
    const e = browserHostEnv();
    expect(e.audioContext).not.toBeNull();
    expect(e.audioContext!()).toBeInstanceOf(Ctor);
    await e.getUserMedia!({ audio: true });
    expect(gum).toHaveBeenCalledWith({ audio: true });
  });
});

// ── The parts, on the machine ────────────────────────────────────────────────

describe('the audio parts drive the machine', () => {
  beforeEach(() => resetI2sSyntheticForTest());
  afterEach(() => vi.unstubAllGlobals());

  const PADS: Record<string, number> = { SCK: 4, BCLK: 4, WS: 5, LRC: 5, SD: 6, DIN: 6 };
  /** A canvas element, near enough: props plus the events the part listens for. */
  const emitter = () => {
    const listeners = new Map<string, Set<(e: Event) => void>>();
    return {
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
    };
  };
  const make = (id: string, props: Record<string, unknown>, pads = PADS) => {
    const el = Object.assign(emitter(), props);
    const behaviour = PartSimulationRegistry.get(id)!;
    const off = behaviour.attachEvents!(
      el as unknown as HTMLElement,
      {} as never,
      (n: string) => pads[n] ?? null,
      `${id}-1`,
    );
    return { el, off: off as () => void };
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it('the amplifier schedules every block it decodes, once switched on', async () => {
    const ctx = new FakeAudioContext();
    vi.stubGlobal('AudioContext', function () {
      return ctx;
    });
    const { el, off } = make('max98357a', { sdMode: 'left', gain: 'float', vdd: 5 });
    // Nothing is playing yet: the element was never clicked.
    expect(feedSink(frame(0.25), { bclk: 4, ws: 5, data: 6 })).toBe(1);
    expect(ctx.scheduled).toHaveLength(0);
    // The click the user makes.
    el.dispatchEvent(new Event('host-audio-toggle'));
    await tick();
    expect(feedSink(frame(0.25), { bclk: 4, ws: 5, data: 6 })).toBe(1);
    expect(ctx.scheduled).toHaveLength(1);
    // What the amplifier decoded is what the speaker is handed, volt for volt.
    const decoded = (el as unknown as { lastOutput: { volts: Float32Array } }).lastOutput.volts;
    expect(Array.from(ctx.scheduled[0].data)).toEqual(Array.from(decoded));
    expect(ctx.scheduled[0].rate).toBe(16000);
    off();
  });

  it('the capsule answers a pull from the machine microphone', async () => {
    const ctx = new FakeAudioContext();
    const { stream } = fakeStream();
    vi.stubGlobal('AudioContext', function () {
      return ctx;
    });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => stream } });
    const { el, off } = make('inmp441', { source: 'silence', spl: 94, lr: 'left' });
    pullSource(4096, 16000, 24, { bclk: 4, ws: 5 }); // the 2^18 SCK start-up
    // Its own model, before the click: a silent capsule.
    const silent = pullSource(2000, 16000, 24, { bclk: 4, ws: 5 })!;
    expect(Math.max(...silent.left.map(Math.abs))).toBeLessThan(INMP441_FULL_SCALE / 100);

    el.dispatchEvent(new Event('host-audio-toggle'));
    await vi.waitFor(() => expect(ctx.processors.length).toBe(1));
    ctx.processors[0].onaudioprocess!({
      inputBuffer: { getChannelData: () => Float32Array.from({ length: 1024 }, () => 0.5) },
    });
    const f = pullSource(2000, 16000, 24, { bclk: 4, ws: 5 })!;
    const peak = Math.max(...f.left.map(Math.abs));
    expect(peak).toBeGreaterThan(0.45 * MIC_FULL_SCALE);
    expect(peak).toBeLessThan(0.55 * MIC_FULL_SCALE);
    expect(f.right.every((v) => v === 0)).toBe(true); // L/R pin still decides the slot
    off();
  });

  it('a tone can stand in for the microphone from the element', async () => {
    const { el, off } = make('inmp441', { source: 'silence', spl: 94, lr: 'left' });
    pullSource(4096, 16000, 24, { bclk: 4, ws: 5 });
    el.dispatchEvent(new Event('host-audio-tone'));
    await tick();
    const f = pullSource(4000, 16000, 24, { bclk: 4, ws: 5 })!;
    expect(Math.max(...f.left.map(Math.abs))).toBeGreaterThan(0.2 * MIC_FULL_SCALE);
    off();
  });

  it('the amplifier reports its decoded block to the meter as before', () => {
    const { el, off } = make('max98357a', { sdMode: 'left', gain: 'float', vdd: 5 });
    feedSink(frame(0.25), { bclk: 4, ws: 5, data: 6 });
    const out = (el as unknown as { lastOutput: { peakV: number; active: boolean } }).lastOutput;
    expect(out.active).toBe(true);
    expect(out.peakV).toBeCloseTo(0.25 * ampFullScaleVolts(5, 9), 2);
    off();
  });
});

// ── The buttons ──────────────────────────────────────────────────────────────

describe('the elements own the switch', () => {
  let window: Record<string, unknown>;

  beforeAll(async () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', {
      pretendToBeVisual: true,
    });
    window = dom.window as unknown as Record<string, unknown>;
    for (const k of ['document', 'window', 'HTMLElement', 'Element', 'Node', 'customElements', 'CustomEvent']) {
      (globalThis as Record<string, unknown>)[k] = window[k];
    }
    await import('../components/velxio-components/Max98357aElement');
    await import('../components/velxio-components/Inmp441Element');
  });

  const mount = (tag: string) => {
    const el = (window.document as Document).createElement(tag) as HTMLElement;
    (window.document as Document).body.appendChild(el);
    (el as unknown as { connectedCallback?: () => void }).connectedCallback?.();
    return el;
  };
  const button = (el: HTMLElement, sel = '[data-host]') =>
    el.shadowRoot!.querySelector(sel) as HTMLElement | null;

  it('the amplifier has one speaker switch, and a click asks the part to start', () => {
    const el = mount('velxio-max98357a');
    const b = button(el);
    expect(b).not.toBeNull();
    expect(b!.textContent).toBe('SPK');
    expect(b!.getAttribute('data-state')).toBe('off');
    const heard = vi.fn();
    el.addEventListener('host-audio-toggle', heard);
    b!.dispatchEvent(new (window.Event as typeof Event)('click'));
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('the amplifier switch shows what the adapter reports', () => {
    const el = mount('velxio-max98357a') as HTMLElement & {
      setHostAudio: (s: string, l: string) => void;
    };
    el.setHostAudio('on', 'SPK');
    expect(button(el)!.getAttribute('data-state')).toBe('on');
    el.setHostAudio('error', 'ERR');
    expect(button(el)!.textContent).toBe('ERR');
    expect(button(el)!.getAttribute('data-state')).toBe('error');
    expect(button(el)!.getAttribute('title')).toMatch(/blocked/i);
  });

  it('the capsule offers the microphone, a tone and a file', () => {
    const el = mount('velxio-inmp441');
    const heard = vi.fn();
    el.addEventListener('host-audio-toggle', heard);
    el.addEventListener('host-audio-tone', heard);
    el.addEventListener('host-audio-file', heard);
    button(el, '[data-mode=mic]')!.dispatchEvent(new (window.Event as typeof Event)('click'));
    button(el, '[data-mode=tone]')!.dispatchEvent(new (window.Event as typeof Event)('click'));
    const input = el.shadowRoot!.querySelector('[data-file]') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.getAttribute('accept')).toBe('audio/*');
    const file = new (window.File as typeof File)(['x'], 'tone.wav', { type: 'audio/wav' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new (window.Event as typeof Event)('change'));
    expect(heard).toHaveBeenCalledTimes(3);
  });

  it('only the live source is lit', () => {
    const el = mount('velxio-inmp441') as HTMLElement & {
      setHostAudio: (s: string, l: string, m?: string) => void;
    };
    el.setHostAudio('on', 'TONE', 'tone');
    const state = (m: string) => button(el, `[data-mode=${m}]`)!.getAttribute('data-state');
    expect(state('tone')).toBe('on');
    expect(state('mic')).toBe('off');
    expect(state('file')).toBe('off');
    el.setHostAudio('off', 'MIC', 'mic');
    expect(state('tone')).toBe('off');
    expect(state('mic')).toBe('off');
  });
});
