/**
 * audio-parts.test.ts: INMP441 microphone and MAX98357A amplifier, on the
 * synthetic I2S broker (simulation/parts/i2sSynthetic.ts).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { PartSimulationRegistry } from '../simulation/parts/PartSimulationRegistry';
import {
  Prng, splToDbfs, splToPeakCode, noiseRmsCode, slotBits, toSlot32, micFrames, micClockValid,
  ampModeFromVoltage, ampProcess, ampFullScaleVolts, AMP_GAIN_DB, INMP441_FULL_SCALE,
  type MicState, type AmpState,
} from '../simulation/parts/AudioParts';
import { feedSink, pullSource, resetI2sSyntheticForTest, type I2sFrame } from '../simulation/parts/i2sSynthetic';

const mic = (o: Partial<MicState> = {}): MicState =>
  ({ source: 'tone', frequency: 1000, spl: 94, lr: false, powered: true, ...o });
const amp = (o: Partial<AmpState> = {}): AmpState =>
  ({ vdd: 5, gain: 'float', mode: 'mix', loadOhms: 4, ...o });

const rms = (a: Int32Array, shift = 0) => {
  let s = 0;
  for (const v of a) s += (v / 2 ** shift) ** 2;
  return Math.sqrt(s / a.length);
};

describe('INMP441 model', () => {
  it('94 dB SPL is -26 dBFS, 120 dB SPL is full scale', () => {
    expect(splToDbfs(94)).toBe(-26);
    expect(splToDbfs(120)).toBe(0);
    expect(splToPeakCode(130)).toBe(INMP441_FULL_SCALE);
  });
  it('a 94 dB SPL tone measures -26 dBFS RMS', () => {
    const f = micFrames(mic(), 4800, 48000, 5000, new Prng())!;
    const r = rms(f.left) / INMP441_FULL_SCALE;
    expect(20 * Math.log10(r)).toBeGreaterThan(-26.5);
    expect(20 * Math.log10(r)).toBeLessThan(-25.5);
  });
  it('noise floor is 33 dB SPL, 61 dB under the 94 dB reference', () => {
    const f = micFrames(mic({ source: 'silence' }), 20000, 48000, 5000, new Prng())!;
    const db = 20 * Math.log10(rms(f.left) / INMP441_FULL_SCALE);
    expect(db).toBeGreaterThan(-88);
    expect(db).toBeLessThan(-86);
    expect(noiseRmsCode()).toBeGreaterThan(0);
  });
  it('left-justifies 24 bits in a 32-bit slot, MSB first, low byte zero', () => {
    expect(toSlot32(0x123456) >>> 0).toBe(0x12345600);
    const b = slotBits(-1);
    expect(b.slice(0, 24).every((x) => x === 1)).toBe(true);
    expect(b.slice(24).every((x) => x === 0)).toBe(true);
    expect(slotBits(0x400000)[1]).toBe(1);
  });
  it('drives only its own slot (L/R pin)', () => {
    const l = micFrames(mic({ lr: false }), 4000, 16000, 5000, new Prng())!;
    const r = micFrames(mic({ lr: true }), 4000, 16000, 5000, new Prng())!;
    expect(l.bits).toBe(24);
    expect(l.right.every((v) => v === 0)).toBe(true);
    expect(l.left.some((v) => v !== 0)).toBe(true);
    expect(r.left.every((v) => v === 0)).toBe(true);
  });
  it('is silent for 2^18 SCK cycles after the clock starts', () => {
    const f = micFrames(mic(), 8000, 16000, 0, new Prng())!;
    const quiet = Math.ceil(2 ** 18 / 64);
    expect(f.left.slice(0, quiet).every((v) => v === 0)).toBe(true);
    expect(f.left.slice(quiet).some((v) => v !== 0)).toBe(true);
  });
  it('rejects clocks outside 7.8 to 50 kHz and an unpowered mic', () => {
    expect(micClockValid(7000)).toBe(false);
    expect(micClockValid(51000)).toBe(false);
    expect(micFrames(mic(), 8, 60000, 0, new Prng())).toBeNull();
    expect(micFrames(mic({ powered: false }), 8, 16000, 0, new Prng())).toBeNull();
  });
});

const tone = (amplitude: number, n = 480, fs = 48000, bits: 16 | 24 | 32 = 16): I2sFrame => {
  const l = new Int32Array(n);
  for (let i = 0; i < n; i++) l[i] = Math.round(amplitude * (2 ** (bits - 1) - 1) * Math.sin((2 * Math.PI * 1000 * i) / fs));
  return { sampleRate: fs, bits, channels: 2, left: l, right: new Int32Array(n) };
};

describe('MAX98357A model', () => {
  it('gain pin table: 15/12/9/6/3 dB', () => {
    expect(AMP_GAIN_DB).toEqual({ 'gnd-100k': 15, gnd: 12, float: 9, vdd: 6, 'vdd-100k': 3 });
  });
  it('SD_MODE voltage thresholds', () => {
    expect(ampModeFromVoltage(0)).toBe('shutdown');
    expect(ampModeFromVoltage(0.5)).toBe('right');
    expect(ampModeFromVoltage(1.0)).toBe('mix');
    expect(ampModeFromVoltage(3.3)).toBe('left');
  });
  it('left mode passes left, mix halves a one-sided signal, right gets silence', () => {
    const f = tone(0.1);
    const full = ampProcess(amp({ mode: 'left' }), f).peakV;
    expect(ampProcess(amp({ mode: 'mix' }), f).peakV).toBeCloseTo(full / 2, 3);
    expect(ampProcess(amp({ mode: 'right' }), f).peakV).toBe(0);
  });
  it('gain steps 3 dB: 12 dB is 3 dB over 9 dB', () => {
    const f = tone(0.01);
    const a = ampProcess(amp({ mode: 'left', gain: 'float' }), f).peakV;
    const b = ampProcess(amp({ mode: 'left', gain: 'gnd' }), f).peakV;
    expect(20 * Math.log10(b / a)).toBeCloseTo(3, 1);
  });
  it('shutdown, bad supply and bad sample rate give silence with a reason', () => {
    expect(ampProcess(amp({ mode: 'shutdown' }), tone(0.5)).reason).toBe('shutdown');
    expect(ampProcess(amp({ vdd: 1.8 }), tone(0.5)).reason).toBe('supply-out-of-range');
    expect(ampProcess(amp(), tone(0.5, 100, 4000)).reason).toBe('sample-rate');
  });
  it('clips at the rail and reports power into the load', () => {
    const o = ampProcess(amp({ mode: 'left', gain: 'gnd-100k' }), tone(1));
    expect(o.clipped).toBe(true);
    expect(o.peakV).toBeCloseTo(0.94 * 5, 3);
    expect(o.powerW).toBeCloseTo(o.rmsV ** 2 / 4, 6);
    expect(ampFullScaleVolts(5, 12)).toBeCloseTo(4.7, 3);
    expect(ampProcess(amp({ mode: 'left', gain: 'gnd' }), tone(0.99)).clipped).toBe(false);
  });
  it('normalises by frame bit depth (24 bit == 16 bit at the same level)', () => {
    const a = ampProcess(amp({ mode: 'left' }), tone(0.2, 480, 48000, 16)).peakV;
    const b = ampProcess(amp({ mode: 'left' }), tone(0.2, 480, 48000, 24)).peakV;
    expect(b).toBeCloseTo(a, 3);
  });
});

describe('bit depth of the broker format', () => {
  it('24-bit plain, 32-bit padded by one byte, 16-bit the top 16', () => {
    const st = mic({ spl: 110 });
    const a = micFrames(st, 3000, 16000, 5000, new Prng(1), 24)!;
    const b = micFrames(st, 3000, 16000, 5000, new Prng(1), 32)!;
    const c = micFrames(st, 3000, 16000, 5000, new Prng(1), 16)!;
    for (let i = 0; i < 3000; i++) {
      expect(b.left[i]).toBe(a.left[i] * 256);
      expect(c.left[i]).toBe(a.left[i] >> 8);
    }
    expect(Math.max(...a.left)).toBeLessThanOrEqual(0x7fffff);
  });
});

describe('parts on the I2S broker', () => {
  beforeEach(() => resetI2sSyntheticForTest());
  const PADS: Record<string, number> = { SCK: 4, BCLK: 4, WS: 5, LRC: 5, SD: 6, DIN: 6 };
  const make = (id: string, props: Record<string, unknown>, pads = PADS) => {
    const el = { ...props } as unknown as HTMLElement;
    const behaviour = PartSimulationRegistry.get(id)!;
    const off = behaviour.attachEvents!(el, {} as never, (n: string) => pads[n] ?? null, `${id}-1`);
    return { el, off: off as () => void };
  };
  it('mic answers a pull on its own pads only', () => {
    const { off } = make('inmp441', { source: 'tone', spl: 100, lr: 'left' });
    pullSource(4096, 16000, 24, { bclk: 4, ws: 5 }); // 2^18 SCK cycles of start-up silence
    const f = pullSource(2000, 16000, 24, { bclk: 4, ws: 5 })!;
    expect(f.sampleRate).toBe(16000);
    expect(f.left.some((v) => v !== 0)).toBe(true);
    expect(pullSource(2000, 16000, 24, { bclk: 9, ws: 5 })).toBeNull();
    off();
    expect(pullSource(10, 16000, 24, { bclk: 4, ws: 5 })).toBeNull();
  });
  it('mic with an unwired clock is on no bus', () => {
    make('inmp441', {}, { SD: 6 });
    expect(pullSource(100, 16000, 24, { bclk: 4, ws: 5 })).toBeNull();
  });
  it('amp decodes a frame the guest transmits on its pads', () => {
    const { el, off } = make('max98357a', { sdMode: 'left', gain: 'float', vdd: 5, loadOhms: 8 });
    expect(feedSink(tone(0.25), { bclk: 4, ws: 5, data: 6 })).toBe(1);
    const out = (el as unknown as { lastOutput: { peakV: number; active: boolean } }).lastOutput;
    expect(out.active).toBe(true);
    expect(out.peakV).toBeCloseTo(0.25 * ampFullScaleVolts(5, 9), 2);
    expect(feedSink(tone(0.25), { bclk: 4, ws: 5, data: 7 })).toBe(0);
    off();
    expect(feedSink(tone(0.25), { bclk: 4, ws: 5 })).toBe(0);
  });
  it('amp keeps the loudest block in maxPeakV/maxRmsV; lastOutput stays the last block; reset zeroes the maxima', () => {
    const { el, off } = make('max98357a', { sdMode: 'left', gain: 'float', vdd: 5, loadOhms: 8 });
    const e = el as unknown as { lastOutput: { peakV: number }; maxPeakV: number; maxRmsV: number; resetMaxOutput: () => void };
    expect(e.maxPeakV).toBe(0);
    feedSink(tone(0.25), { bclk: 4, ws: 5, data: 6 });
    const loud = e.lastOutput.peakV;
    expect(loud).toBeGreaterThan(0.1);
    const silence = { ...tone(0.25), left: new Int32Array(80), right: new Int32Array(80) } as I2sFrame;
    feedSink(silence, { bclk: 4, ws: 5, data: 6 });
    expect(e.lastOutput.peakV).toBe(0); // one block says nothing about the tone
    expect(e.maxPeakV).toBeCloseTo(loud, 6);
    expect(e.maxRmsV).toBeGreaterThan(0);
    e.resetMaxOutput();
    expect(e.maxPeakV).toBe(0);
    expect(e.maxRmsV).toBe(0);
    off();
  });
});
