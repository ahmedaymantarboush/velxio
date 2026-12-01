/**
 * hostAudio.ts: the two pieces that put the I2S audio parts on the machine the
 * user is sitting at.
 *
 * WHAT WAS MISSING. The MAX98357A decoded every block the guest clocked out and
 * reported peak volts and clipping, and the INMP441 synthesised its own capsule
 * signal, but neither touched the host: a user saw a meter move and heard
 * nothing, and could not speak into the microphone. Every other part that makes
 * a sound (the buzzer, ComplexParts.ts) opens an AudioContext; the audio parts
 * did not, because the guest's samples arrive as blocks from the engine rather
 * than as notes a part schedules for itself.
 *
 * WHAT THIS IS. Two small adapters, both inert until the user turns them on:
 *
 *   HostSpeaker  schedules the decoded blocks on an AudioContext, so the
 *                amplifier drives the machine's speakers the way it drives its
 *                own SPK terminals.
 *   HostMic      turns the machine's microphone (or a tone, or a file the user
 *                picked) into the samples the INMP441's capsule would produce.
 *
 * WHY THE USER'S CLICK IS THE SWITCH. Browsers only start an AudioContext or
 * open a microphone from a gesture, so the element's own button is the
 * permission prompt as well as the switch: nothing here runs on attach, and a
 * part that is merely placed on the canvas stays silent and inert.
 *
 * TIME IS THE CONTEXT'S. Blocks are scheduled against `ctx.currentTime` with a
 * lead, never against wall-clock deltas, so a simulation that stalls for a
 * second does not smear the audio: the queue either holds its place or the
 * speaker re-anchors after the gap. A block that arrives while the queue is
 * already far ahead is dropped rather than queued, which is what a real
 * amplifier does with samples it cannot play in time.
 */

export type HostState = 'off' | 'starting' | 'on' | 'error';

/** What the adapters are allowed to use. Tests hand in fakes; browsers get the globals. */
export interface HostAudioEnv {
  /** Factory for a browser AudioContext, or null where there is none. */
  audioContext: (() => AudioContext | null) | null;
  /** navigator.mediaDevices.getUserMedia, or null where there is none. */
  getUserMedia: ((constraints: MediaStreamConstraints) => Promise<MediaStream>) | null;
}

/** The globals this browser offers, or nulls where it offers none (jsdom, SSR). */
export function browserHostEnv(): HostAudioEnv {
  const g = globalThis as unknown as {
    AudioContext?: new () => AudioContext;
    webkitAudioContext?: new () => AudioContext;
    navigator?: { mediaDevices?: { getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream> } };
  };
  const Ctor = g.AudioContext ?? g.webkitAudioContext ?? null;
  const gum = g.navigator?.mediaDevices?.getUserMedia;
  return {
    audioContext: Ctor ? () => new Ctor() : null,
    getUserMedia: gum ? (c) => gum.call(g.navigator!.mediaDevices, c) : null,
  };
}

/** How far ahead of the context's clock a block is placed, in seconds. */
const LEAD_SECONDS = 0.06;
/** Past this much queued audio the speaker drops blocks instead of growing. */
const MAX_QUEUE_SECONDS = 0.5;
/** Below this much queued audio the speaker re-anchors to now + lead. */
const STARVED_SECONDS = 0.005;

// ─── Speaker ─────────────────────────────────────────────────────────────────

export class HostSpeaker {
  state: HostState = 'off';
  /** Why it is not playing, when state is 'error'. */
  reason = '';
  private ctx: AudioContext | null = null;
  private env: HostAudioEnv;
  private queueEnd = 0;
  private blocks = 0;
  private dropped = 0;

  constructor(env: HostAudioEnv = browserHostEnv()) {
    this.env = env;
  }

  get enabled(): boolean {
    return this.state === 'on';
  }

  /** Blocks actually scheduled, and blocks dropped for being too late. */
  get stats(): { blocks: number; dropped: number } {
    return { blocks: this.blocks, dropped: this.dropped };
  }

  /** Open the context. Call from a user gesture; safe to call twice. */
  async enable(): Promise<boolean> {
    if (this.state === 'on') return true;
    if (!this.env.audioContext) {
      this.state = 'error';
      this.reason = 'no-audio-context';
      return false;
    }
    this.state = 'starting';
    try {
      const ctx = this.ctx ?? this.env.audioContext();
      if (!ctx) {
        this.state = 'error';
        this.reason = 'no-audio-context';
        return false;
      }
      this.ctx = ctx;
      if (ctx.state === 'suspended') await ctx.resume();
      this.queueEnd = 0;
      this.state = 'on';
      this.reason = '';
      return true;
    } catch (e) {
      this.state = 'error';
      this.reason = e instanceof Error ? e.message : 'audio-context-failed';
      return false;
    }
  }

  /** Stop playing and release the context. */
  disable(): void {
    const ctx = this.ctx;
    this.ctx = null;
    this.queueEnd = 0;
    this.state = 'off';
    this.reason = '';
    try {
      void ctx?.close?.();
    } catch {
      /* a closed or foreign context */
    }
  }

  /**
   * Play one decoded block. `volts` is the amplifier's output, one value per
   * frame; the speaker is a load on it, so the samples are played as they are.
   */
  push(volts: Float32Array, sampleRate: number): boolean {
    if (this.state !== 'on' || !this.ctx) return false;
    if (!volts.length || !(sampleRate > 0)) return false;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const duration = volts.length / sampleRate;
    if (this.queueEnd - now > MAX_QUEUE_SECONDS) {
      this.dropped += 1;
      return false;
    }
    if (this.queueEnd - now < STARVED_SECONDS) this.queueEnd = now + LEAD_SECONDS;
    try {
      const buffer = ctx.createBuffer(1, volts.length, sampleRate);
      buffer.copyToChannel(volts as Float32Array<ArrayBuffer>, 0);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.start(this.queueEnd);
      this.queueEnd += duration;
      this.blocks += 1;
      return true;
    } catch (e) {
      this.state = 'error';
      this.reason = e instanceof Error ? e.message : 'schedule-failed';
      return false;
    }
  }
}

// ─── Microphone ──────────────────────────────────────────────────────────────

export type HostMicMode = 'mic' | 'tone' | 'file';

/** The capsule's full scale, as the INMP441 model counts it (24-bit codes). */
export const MIC_FULL_SCALE = 0x7fffff;

export class HostMic {
  state: HostState = 'off';
  reason = '';
  /** Where the samples come from: the machine's mic, a test tone, or a file. */
  mode: HostMicMode = 'mic';
  /** Tone frequency, Hz, used when mode is 'tone'. */
  toneHz = 1000;
  /** Peak amplitude 0..1 of the tone, used when mode is 'tone'. */
  tonePeak = 0.25;
  private env: HostAudioEnv;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: ScriptProcessorNode | null = null;
  private ring = new Float32Array(0);
  private write = 0;
  private filled = 0;
  private srcRate = 48000;
  private file: Float32Array | null = null;
  private fileRate = 48000;
  private filePos = 0;
  private tonePhase = 0;

  constructor(env: HostAudioEnv = browserHostEnv()) {
    this.env = env;
  }

  get enabled(): boolean {
    return this.state === 'on';
  }

  /** Open the microphone. Call from a user gesture; safe to call twice. */
  async enable(): Promise<boolean> {
    if (this.state === 'on') return true;
    if (this.mode === 'tone' || this.mode === 'file') {
      this.state = 'on';
      this.reason = '';
      return true;
    }
    if (!this.env.getUserMedia || !this.env.audioContext) {
      this.state = 'error';
      this.reason = 'no-microphone';
      return false;
    }
    this.state = 'starting';
    try {
      const stream = await this.env.getUserMedia({ audio: true });
      const ctx = this.ctx ?? this.env.audioContext();
      if (!ctx) {
        this.state = 'error';
        this.reason = 'no-audio-context';
        return false;
      }
      this.ctx = ctx;
      if (ctx.state === 'suspended') await ctx.resume();
      const source = ctx.createMediaStreamSource(stream);
      // 1024 frames is the smallest buffer every engine accepts; the ring keeps
      // about a second of it so a slow frame does not starve the guest.
      const node = ctx.createScriptProcessor(1024, 1, 1);
      this.srcRate = ctx.sampleRate || 48000;
      this.ring = new Float32Array(Math.max(4096, Math.ceil(this.srcRate)));
      this.write = 0;
      this.filled = 0;
      node.onaudioprocess = (e: AudioProcessingEvent) => {
        const input = e.inputBuffer.getChannelData(0);
        for (let i = 0; i < input.length; i++) {
          this.ring[this.write] = input[i];
          this.write = (this.write + 1) % this.ring.length;
          if (this.filled < this.ring.length) this.filled += 1;
        }
      };
      source.connect(node);
      // A ScriptProcessor only runs while it is connected to something; a
      // muted gain node keeps it pulling without playing the mic back.
      const sink = ctx.createGain();
      sink.gain.value = 0;
      node.connect(sink);
      sink.connect(ctx.destination);
      this.stream = stream;
      this.node = node;
      this.state = 'on';
      this.reason = '';
      return true;
    } catch (e) {
      this.state = 'error';
      this.reason = e instanceof Error ? e.message : 'microphone-refused';
      return false;
    }
  }

  /** Close the microphone and stop the stream. */
  disable(): void {
    const node = this.node;
    const stream = this.stream;
    const ctx = this.ctx;
    this.node = null;
    this.stream = null;
    this.ctx = null;
    this.filled = 0;
    this.write = 0;
    this.state = 'off';
    this.reason = '';
    try {
      if (node) node.onaudioprocess = null;
      node?.disconnect();
    } catch {
      /* already gone */
    }
    try {
      stream?.getTracks().forEach((t) => t.stop());
    } catch {
      /* already stopped */
    }
    try {
      void ctx?.close?.();
    } catch {
      /* already closed */
    }
  }

  /** Switch source; turning the mic off and on again is the caller's business. */
  setMode(mode: HostMicMode): void {
    this.mode = mode;
    if (mode !== 'mic') this.disable();
    if (mode === 'tone' || mode === 'file') {
      this.state = 'on';
      this.reason = '';
    }
  }

  /** A tone the user can hear without a microphone (and without permission). */
  setTone(hz: number, peak = this.tonePeak): void {
    this.toneHz = hz;
    this.tonePeak = Math.max(0, Math.min(1, peak));
    this.mode = 'tone';
    this.state = 'on';
    this.reason = '';
  }

  /** Decode an audio file the user picked and loop it as the capsule's signal. */
  async setFile(file: Blob): Promise<boolean> {
    const Ctx = this.env.audioContext;
    if (!Ctx) {
      this.state = 'error';
      this.reason = 'no-audio-context';
      return false;
    }
    try {
      const bytes = await file.arrayBuffer();
      const ctx = this.ctx ?? Ctx();
      if (!ctx) {
        this.state = 'error';
        this.reason = 'no-audio-context';
        return false;
      }
      this.ctx = ctx;
      const decoded = await ctx.decodeAudioData(bytes);
      this.file = decoded.getChannelData(0).slice();
      this.fileRate = decoded.sampleRate;
      this.filePos = 0;
      this.mode = 'file';
      this.state = 'on';
      this.reason = '';
      return true;
    } catch (e) {
      this.state = 'error';
      this.reason = e instanceof Error ? e.message : 'decode-failed';
      return false;
    }
  }

  /**
   * `n` samples at `targetRate`, resampled from whatever the source runs at,
   * or null when the mic is off or has nothing buffered yet.
   */
  read(n: number, targetRate: number): Float32Array | null {
    if (this.state !== 'on' || n <= 0 || !(targetRate > 0)) return null;
    if (this.mode === 'tone') return this.readTone(n, targetRate);
    if (this.mode === 'file') return this.readFile(n, targetRate);
    if (this.filled === 0) return null;
    const out = new Float32Array(n);
    const step = this.srcRate / targetRate;
    const available = this.filled;
    for (let i = 0; i < n; i++) {
      // Linear interpolation between the two source samples around the cursor.
      const pos = i * step;
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      if (i0 + 1 >= available) {
        out[i] = this.at(i0, available);
        continue;
      }
      const a = this.at(i0, available);
      const b = this.at(i0 + 1, available);
      out[i] = a + (b - a) * frac;
    }
    // The frames just handed out are consumed: drop them from the ring so a
    // later pull reads fresh audio instead of repeating.
    const used = Math.min(available, Math.ceil(n * step));
    this.filled = Math.max(0, available - used);
    return out;
  }

  private at(index: number, available: number): number {
    const back = Math.min(available - 1, Math.max(0, index));
    const pos = (this.write - available + back + this.ring.length * 2) % this.ring.length;
    return this.ring[pos] ?? 0;
  }

  private readTone(n: number, targetRate: number): Float32Array {
    const out = new Float32Array(n);
    const w = (2 * Math.PI * this.toneHz) / targetRate;
    for (let i = 0; i < n; i++) {
      out[i] = Math.sin(this.tonePhase) * this.tonePeak;
      this.tonePhase += w;
      if (this.tonePhase > 2 * Math.PI) this.tonePhase -= 2 * Math.PI;
    }
    return out;
  }

  private readFile(n: number, targetRate: number): Float32Array | null {
    const src = this.file;
    if (!src || !src.length) return null;
    const out = new Float32Array(n);
    const step = this.fileRate / targetRate;
    for (let i = 0; i < n; i++) {
      const pos = this.filePos + i * step;
      const i0 = Math.floor(pos) % src.length;
      const i1 = (i0 + 1) % src.length;
      const frac = pos - Math.floor(pos);
      out[i] = src[i0] + (src[i1] - src[i0]) * frac;
    }
    this.filePos = (this.filePos + n * step) % src.length;
    return out;
  }
}

/** A label for the part's button, from the adapter's state. */
export function hostStateLabel(kind: 'speaker' | 'mic', state: HostState, mode?: HostMicMode): string {
  if (state === 'on') return kind === 'speaker' ? 'SPK' : mode === 'tone' ? 'TONE' : mode === 'file' ? 'FILE' : 'MIC';
  if (state === 'starting') return '...';
  if (state === 'error') return 'ERR';
  return kind === 'speaker' ? 'SPK' : 'MIC';
}
