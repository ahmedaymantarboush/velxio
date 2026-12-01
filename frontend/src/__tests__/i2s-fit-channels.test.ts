import { describe, expect, it } from 'vitest';
import { fitChannels, type I2sFrame } from '../simulation/buses/i2sFrame';

const stereo = (l: number[], r: number[]): I2sFrame => ({
  sampleRate: 16000,
  bits: 32,
  channels: 2,
  left: Int32Array.from(l),
  right: Int32Array.from(r),
});

describe('fitChannels', () => {
  it('collapses a stereo mic block to the driven slot for a mono guest', () => {
    const f = fitChannels(stereo([5, 6, 7], [0, 0, 0]), 1);
    expect(f.channels).toBe(1);
    expect(Array.from(f.left)).toEqual([5, 6, 7]);
  });
  it('takes the right slot when only the right slot is driven', () => {
    const f = fitChannels(stereo([0, 0], [9, 8]), 1);
    expect(Array.from(f.left)).toEqual([9, 8]);
  });
  it('leaves a matching block alone', () => {
    const s = stereo([1], [2]);
    expect(fitChannels(s, 2)).toBe(s);
  });
});
