import { describe, expect, it } from 'vitest';
import { ampProcess } from '../simulation/parts/AudioParts';
import type { I2sBits, I2sFrame } from '../simulation/buses/i2sFrame';

const st = { vdd: 5, gain: 'float', mode: 'mix', loadOhms: 4 } as const;

/** A 1 kHz half-scale sine, as plain signed integers of `bits` width (the frame contract). */
function sine(bits: I2sBits, amp = 0.5): I2sFrame {
  const n = 80;
  const full = 2 ** (bits - 1);
  const x = Int32Array.from({ length: n }, (_, i) => Math.round(Math.sin((2 * Math.PI * i) / 16) * amp * full));
  return { sampleRate: 16000, bits, channels: 2, left: x, right: x.slice() };
}

describe('MAX98357A decode at every slot width', () => {
  it('16, 24 and 32-bit frames of the same waveform give the same output', () => {
    const p = ([8, 16, 24, 32] as const).map((b) => ampProcess(st as never, sine(b)).peakV);
    for (const v of p) expect(v).toBeGreaterThan(0.5);
    for (const v of p) expect(Math.abs(v - p[3])).toBeLessThan(p[3] * 0.02);
  });
  it('a 32-bit slot with a 16-bit sample left-justified into it is full scale, not silence', () => {
    // 16-bit sample 16384 left-justified in the slot = 16384 << 16 as an int32.
    const x = Int32Array.from({ length: 80 }, (_, i) => (i % 2 ? -16384 : 16384) << 16);
    const out = ampProcess(st as never, { sampleRate: 16000, bits: 32, channels: 2, left: x, right: x.slice() });
    const ref = ampProcess(st as never, sine(16, 0.5));
    expect(out.peakV).toBeGreaterThan(0.5);
    expect(Math.abs(out.peakV - ref.peakV)).toBeLessThan(ref.peakV * 0.02);
  });
  it('the same sample RIGHT-justified in a 32-bit slot is near-silent (what a mis-set data width would give)', () => {
    const x = Int32Array.from({ length: 80 }, (_, i) => (i % 2 ? -16384 : 16384));
    const out = ampProcess(st as never, { sampleRate: 16000, bits: 32, channels: 2, left: x, right: x.slice() });
    expect(out.active).toBe(true);
    expect(out.peakV).toBeLessThan(0.001);
  });
});
