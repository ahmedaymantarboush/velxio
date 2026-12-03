/**
 * AudioParts.ts: the INMP441 I2S MEMS microphone and the MAX98357A I2S
 * class-D amplifier.
 *
 * INMP441 (InvenSense / TDK datasheet DS-INMP441, rev 1.2):
 *   - 24-bit two's complement, MSB first, in a 32-bit I2S slot (the low
 *     8 bits are zero); data is valid from the second SCK after WS changes
 *     (standard Philips I2S, one-bit delay).
 *   - Sensitivity -26 dBFS at 94 dB SPL, 1 kHz (so 0 dBFS = 120 dB SPL); SNR
 *     61 dBA; acoustic overload point 120 dB SPL; equivalent input noise
 *     33 dB SPL; flat response 60 Hz to 15 kHz; sample rate 7.8 to 50 kHz
 *     (SCK 0.5 to 3.2 MHz, fs = SCK / 64).
 *   - L/R pin: low = the mic drives the left slot (WS low), high = right.
 *     In the other slot SD is high impedance: the controller reads zeros
 *     (a wired-low line) or floats.
 *   - Power-up: output is silent for 2^18 SCK cycles (about 83 ms at 3.1 MHz).
 *
 * MAX98357A (Analog Devices / Maxim datasheet 19-8590 rev 2):
 *   - Accepts 8 to 96 kHz, 16/24/32 bit I2S (and left-justified / TDM);
 *     decodes one channel, or (L+R)/2, chosen by SD_MODE.
 *   - GAIN pin selects 3, 6, 9, 12 or 15 dB (15 dB: 100 kOhm to GND; 12 dB:
 *     GND; 9 dB: floating; 6 dB: VDD; 3 dB: 100 kOhm to VDD).
 *   - SD_MODE: low = shutdown, 0.16..0.77 V right, 0.77..1.4 V (L+R)/2,
 *     above 1.4 V left. Floating (1 MOhm pull-up on the breakout) = (L+R)/2.
 *   - Supply 2.5 to 5.5 V; the BTL output cannot swing past about VDD.
 *
 * Accuracy label (per Ahmed's part-by-part accuracy rule):
 *   INMP441: datasheet figures above (sensitivity, SNR, AOP, bit format).
 *   MAX98357A: digital decoding, gain table, channel select and shutdown are
 *   datasheet exact; the analogue output amplitude (digital full scale to
 *   volts) and THD are a first-order model, marked APPROXIMATE (known-gaps KG-011).
 */

import { PartSimulationRegistry } from './PartSimulationRegistry';
import { attachI2sEndpoint, type I2sBits, type I2sFrame } from './i2sSynthetic';
import { HostMic, HostSpeaker, hostStateLabel, MIC_FULL_SCALE } from '../audio/hostAudio';

// ─── INMP441 model ───────────────────────────────────────────────────────────

export const INMP441_SENSITIVITY_DBFS = -26; // at 94 dB SPL
export const INMP441_REF_SPL = 94;
export const INMP441_FS_SPL = INMP441_REF_SPL - INMP441_SENSITIVITY_DBFS; // 120
export const INMP441_AOP_SPL = 120;
export const INMP441_NOISE_SPL = 33; // equivalent input noise, dBA
export const INMP441_MIN_FS = 7800;
export const INMP441_MAX_FS = 50000;
export const INMP441_FULL_SCALE = 0x7fffff; // 24-bit

/** dB SPL to a peak dBFS for a sine (94 dB SPL -> -26 dBFS). */
export function splToDbfs(spl: number): number {
  return spl - INMP441_FS_SPL;
}

/** Peak 24-bit code of a sine at `spl` dB SPL (clipped at digital full scale). */
export function splToPeakCode(spl: number): number {
  // dB SPL is RMS; a sine's peak is sqrt(2) above it, and sensitivity is
  // quoted for RMS, so 94 dB SPL RMS = -26 dBFS RMS.
  const rmsFs = Math.pow(10, splToDbfs(spl) / 20);
  return Math.min(INMP441_FULL_SCALE, Math.round(rmsFs * Math.SQRT2 * INMP441_FULL_SCALE));
}

/** RMS noise floor in 24-bit codes (33 dB SPL equivalent input noise). */
export function noiseRmsCode(): number {
  return Math.pow(10, splToDbfs(INMP441_NOISE_SPL) / 20) * INMP441_FULL_SCALE;
}

export type MicSource = 'tone' | 'silence' | 'noise';

export interface MicState {
  source: MicSource;
  frequency: number;
  /** Sound pressure level at the capsule, dB SPL (RMS). */
  spl: number;
  /** L/R pin: false = left slot, true = right slot. */
  lr: boolean;
  powered: boolean;
}

/** Deterministic noise (xorshift32) so tests and replays repeat. */
export class Prng {
  private s: number;
  constructor(seed = 0x1234abcd) {
    this.s = seed;
  }
  next(): number {
    let x = this.s;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.s = x >>> 0;
    return this.s / 0x100000000;
  }
  /** Approximate N(0,1) by summing 12 uniforms. */
  gauss(): number {
    let a = 0;
    for (let i = 0; i < 12; i++) a += this.next();
    return a - 6;
  }
}

/** The 24-bit code the capsule + ADC produce, before I2S slot justification. */
export function micSample(st: MicState, tSec: number, rng: Prng): number {
  let v = rng.gauss() * noiseRmsCode();
  if (st.source === 'tone') {
    v += splToPeakCode(Math.min(st.spl, INMP441_AOP_SPL + 6)) * Math.sin(2 * Math.PI * st.frequency * tSec);
  } else if (st.source === 'noise') {
    const rms = Math.pow(10, splToDbfs(st.spl) / 20) * INMP441_FULL_SCALE;
    v += rng.gauss() * rms;
  }
  // The band-limiting is the capsule's; above 15 kHz the response rolls off.
  const c = Math.max(-INMP441_FULL_SCALE - 1, Math.min(INMP441_FULL_SCALE, Math.round(v)));
  return c;
}

/** Justify a 24-bit code into the 32-bit slot the controller reads (low byte zero). */
export function toSlot32(code24: number): number {
  return (code24 << 8) | 0;
}

/** The 32 bits on SD for one slot, MSB first (bit 0 is the I2S delay bit: 0). */
export function slotBits(code24: number): number[] {
  const w = toSlot32(code24) >>> 0;
  const bits: number[] = [];
  for (let i = 31; i >= 0; i--) bits.push((w >>> i) & 1);
  return bits;
}

/**
 * The broker's sample format: a plain signed integer of `bits` width (not
 * shifted to the top of the Int32). The capsule is 24-bit; a controller that
 * reads 16 gets the top 16 bits, one that reads 32 gets the 24-bit code in the
 * top of the slot, as the silicon's zero-padded low byte.
 */
export function codeAtBits(code24: number, bits: I2sBits): number {
  if (bits === 24) return code24;
  if (bits === 32) return code24 * 256;
  if (bits === 16) return code24 >> 8;
  return code24 >> 16;
}

/** Whether the SCK/WS pair is within the datasheet window. */
export function micClockValid(sampleRate: number): boolean {
  return sampleRate >= INMP441_MIN_FS && sampleRate <= INMP441_MAX_FS;
}

export const INMP441_STARTUP_CYCLES = 1 << 18;

/** Build n frames of microphone output for the controller, starting at sample index `start`. */
export function micFrames(
  st: MicState,
  n: number,
  sampleRate: number,
  start: number,
  rng: Prng,
  bits: I2sBits = 24,
): I2sFrame | null {
  if (!st.powered || !micClockValid(sampleRate)) return null;
  const left = new Int32Array(n);
  const right = new Int32Array(n);
  const target = st.lr ? right : left;
  // 2^18 SCK cycles of silence after the clock starts; SCK = 64 * fs.
  const startupSamples = Math.ceil(INMP441_STARTUP_CYCLES / 64);
  for (let i = 0; i < n; i++) {
    const idx = start + i;
    target[i] = idx < startupSamples ? 0 : codeAtBits(micSample(st, idx / sampleRate, rng), bits);
  }
  return { sampleRate, bits, channels: 2, left, right };
}

// ─── MAX98357A model ─────────────────────────────────────────────────────────

export type AmpGainPin = 'gnd-100k' | 'gnd' | 'float' | 'vdd' | 'vdd-100k';
export const AMP_GAIN_DB: Record<AmpGainPin, number> = {
  'gnd-100k': 15,
  gnd: 12,
  float: 9,
  vdd: 6,
  'vdd-100k': 3,
};

export type AmpChannel = 'shutdown' | 'right' | 'mix' | 'left';

/** SD_MODE pin voltage to its mode (datasheet thresholds). */
export function ampModeFromVoltage(v: number): AmpChannel {
  if (v < 0.16) return 'shutdown';
  if (v < 0.77) return 'right';
  if (v < 1.4) return 'mix';
  return 'left';
}

export const AMP_MIN_FS = 8000;
export const AMP_MAX_FS = 96000;
export const AMP_MIN_VDD = 2.5;
export const AMP_MAX_VDD = 5.5;

/** APPROXIMATE: digital full scale at 12 dB gain just reaches the rail, 0.94 VDD peak, so 15 dB clips above -3 dBFS. */
const CLIP_FRACTION = 0.94;
const REF_GAIN_DB = 12;

export function ampFullScaleVolts(vdd: number, gainDb: number): number {
  return CLIP_FRACTION * vdd * Math.pow(10, (gainDb - REF_GAIN_DB) / 20);
}

export interface AmpState {
  vdd: number;
  gain: AmpGainPin;
  mode: AmpChannel;
  loadOhms: number;
}

export interface AmpOutput {
  /** Differential output at each sample, volts. */
  volts: Float32Array;
  sampleRate: number;
  peakV: number;
  rmsV: number;
  powerW: number;
  clipped: boolean;
  active: boolean;
  reason?: string;
}

/** Decode a block into the speaker voltage. Samples are normalised by frame.bits. */
export function ampProcess(st: AmpState, f: I2sFrame): AmpOutput {
  const silent = (reason: string): AmpOutput => ({
    volts: new Float32Array(f.left.length),
    sampleRate: f.sampleRate,
    peakV: 0,
    rmsV: 0,
    powerW: 0,
    clipped: false,
    active: false,
    reason,
  });
  if (st.vdd < AMP_MIN_VDD || st.vdd > AMP_MAX_VDD) return silent('supply-out-of-range');
  if (st.mode === 'shutdown') return silent('shutdown');
  if (f.sampleRate < AMP_MIN_FS || f.sampleRate > AMP_MAX_FS) return silent('sample-rate');
  const n = f.left.length;
  const norm = Math.pow(2, f.bits - 1);
  const fs = ampFullScaleVolts(st.vdd, AMP_GAIN_DB[st.gain]);
  const clip = CLIP_FRACTION * st.vdd;
  const volts = new Float32Array(n);
  let peak = 0;
  let sumSq = 0;
  let clipped = false;
  for (let i = 0; i < n; i++) {
    const l = f.left[i] / norm;
    const r = (f.channels === 2 ? f.right[i] : f.left[i]) / norm;
    const x = st.mode === 'left' ? l : st.mode === 'right' ? r : (l + r) / 2;
    let v = x * fs;
    if (v > clip) {
      v = clip;
      clipped = true;
    } else if (v < -clip) {
      v = -clip;
      clipped = true;
    }
    volts[i] = v;
    peak = Math.max(peak, Math.abs(v));
    sumSq += v * v;
  }
  const rms = n ? Math.sqrt(sumSq / n) : 0;
  return {
    volts,
    sampleRate: f.sampleRate,
    peakV: peak,
    rmsV: rms,
    powerW: (rms * rms) / st.loadOhms,
    clipped,
    active: true,
  };
}

// ─── Part registration ───────────────────────────────────────────────────────

const num = (v: unknown, d: number): number => {
  const n = typeof v === 'string' ? parseFloat(v) : (v as number);
  return typeof n === 'number' && Number.isFinite(n) ? n : d;
};
const str = (v: unknown, d: string): string => (typeof v === 'string' && v ? v : d);

const pad = (getPin: (n: string) => number | null, n: string): number | undefined => {
  const v = getPin(n);
  return typeof v === 'number' ? v : undefined;
};

PartSimulationRegistry.register('inmp441', {
  attachEvents: (element, _sim, getPin, componentId) => {
    const el = element as unknown as Record<string, unknown> & HTMLElement;
    if (!componentId) return () => {};
    const rng = new Prng();
    let cursor = 0;
    // The machine's microphone (or a tone, or a file) when the user turns it on
    // with the part's button; the capsule's own model otherwise.
    const hostMic = new HostMic();
    const showHost = (): void => {
      try {
        (el as { setHostAudio?: (s: string, l: string, m?: string) => void }).setHostAudio?.(
          hostMic.state,
          hostStateLabel('mic', hostMic.state, hostMic.mode),
          hostMic.mode,
        );
      } catch {
        /* headless */
      }
    };
    /** Turn the current source off, or switch to `mode` and turn that on. */
    const pick = async (mode: 'mic' | 'tone' | 'file'): Promise<void> => {
      if (hostMic.enabled && hostMic.mode === mode) hostMic.disable();
      else {
        hostMic.setMode(mode);
        await hostMic.enable();
      }
      showHost();
    };
    const onToggle = (): Promise<void> => pick('mic');
    const onTone = (): Promise<void> => pick('tone');
    const onFile = async (e: Event): Promise<void> => {
      const file = (e as CustomEvent<{ file?: Blob }>).detail?.file;
      if (!file) return;
      await hostMic.setFile(file);
      showHost();
    };
    el.addEventListener?.('host-audio-toggle', onToggle);
    el.addEventListener?.('host-audio-tone', onTone);
    el.addEventListener?.('host-audio-file', onFile as EventListener);
    const state = (): MicState => ({
      source: str(el.source, 'tone') as MicSource,
      frequency: num(el.frequency, 1000),
      spl: num(el.spl, 94),
      lr: String(el.lr ?? 'left') === 'right',
      powered: el.powered !== false,
    });
    const handle = attachI2sEndpoint(
      {
        owner: componentId,
        role: 'source',
        pins: { sck: pad(getPin, 'SCK'), ws: pad(getPin, 'WS'), sd: pad(getPin, 'SD') },
      },
      {
        pull: (n, fs, bits) => {
          const st = state();
          const fromHost = hostMic.enabled && st.powered && micClockValid(fs) ? hostMic.read(n, fs) : null;
          let f: I2sFrame | null;
          if (fromHost) {
            // The same slot the capsule's own samples take: the machine's
            // microphone is now the sound at the capsule, at its full scale.
            const left = new Int32Array(n);
            const right = new Int32Array(n);
            const target = st.lr ? right : left;
            const startupSamples = Math.ceil(INMP441_STARTUP_CYCLES / 64);
            for (let i = 0; i < n; i++) {
              const idx = cursor + i;
              target[i] =
                idx < startupSamples
                  ? 0
                  : codeAtBits(Math.round(fromHost[i] * MIC_FULL_SCALE), bits);
            }
            cursor += n;
            f = { sampleRate: fs, bits, channels: 2, left, right };
          } else {
            f = micFrames(st, n, fs, cursor, rng, bits);
            if (f) cursor += n;
            else cursor = 0;
          }
          try {
            (el as { level?: number }).level = f ? Math.abs(f.left[n - 1] || f.right[n - 1]) / 2 ** (f.bits - 1) : 0;
          } catch {
            /* headless */
          }
          return f;
        },
      },
    );
    return () => {
      el.removeEventListener?.('host-audio-toggle', onToggle);
      el.removeEventListener?.('host-audio-tone', onTone);
      el.removeEventListener?.('host-audio-file', onFile as EventListener);
      hostMic.disable();
      handle.dispose();
    };
  },
});

PartSimulationRegistry.register('max98357a', {
  attachEvents: (element, _sim, getPin, componentId) => {
    const el = element as unknown as Record<string, unknown> & HTMLElement;
    if (!componentId) return () => {};
    // The machine's speakers, opened by the part's own button: browsers only
    // start an AudioContext from a gesture, and a part nobody switched on has
    // no business making noise.
    const speaker = new HostSpeaker();
    const showHost = (): void => {
      try {
        (el as { setHostAudio?: (s: string, l: string) => void }).setHostAudio?.(
          speaker.state,
          hostStateLabel('speaker', speaker.state),
        );
      } catch {
        /* headless */
      }
    };
    const onToggle = async (): Promise<void> => {
      if (speaker.enabled) speaker.disable();
      else await speaker.enable();
      showHost();
    };
    el.addEventListener?.('host-audio-toggle', onToggle);
    (el as Record<string, unknown>).maxPeakV = 0;
    (el as Record<string, unknown>).maxRmsV = 0;
    /** Zero the running maxima (maxPeakV, maxRmsV) before a window you want to measure. */
    (el as Record<string, unknown>).resetMaxOutput = (): void => {
      (el as Record<string, unknown>).maxPeakV = 0;
      (el as Record<string, unknown>).maxRmsV = 0;
    };
    const handle = attachI2sEndpoint(
      {
        owner: componentId,
        role: 'sink',
        pins: { sck: pad(getPin, 'BCLK'), ws: pad(getPin, 'LRC'), sd: pad(getPin, 'DIN') },
      },
      {
        onFrame: (f) => {
          const out = ampProcess(
            {
              vdd: num(el.vdd, 5),
              gain: str(el.gain, 'float') as AmpGainPin,
              mode: str(el.sdMode, 'mix') as AmpChannel,
              loadOhms: num(el.loadOhms, 4),
            },
            f,
          );
          (el as Record<string, unknown>).lastOutput = out;
          // lastOutput is ONE block (about 5 ms): between tones it is silence, so
          // reading it once says nothing about what played. These keep the loudest
          // block since the last reset. Not a replacement: lastOutput is unchanged.
          const e = el as Record<string, unknown>;
          e.maxPeakV = Math.max(num(e.maxPeakV, 0), out.peakV);
          e.maxRmsV = Math.max(num(e.maxRmsV, 0), out.rmsV);
          try {
            (el as { setLevel?: (v: number, clipped: boolean) => void }).setLevel?.(
              out.peakV,
              out.clipped,
            );
          } catch {
            /* headless */
          }
          // The speaker is a load on the amplifier: what it decoded is what
          // leaves it. Silent blocks (shutdown, bad supply) are not scheduled.
          if (out.active) speaker.push(out.volts, out.sampleRate);
        },
      },
    );
    return () => {
      el.removeEventListener?.('host-audio-toggle', onToggle);
      speaker.disable();
      handle.dispose();
    };
  },
});
