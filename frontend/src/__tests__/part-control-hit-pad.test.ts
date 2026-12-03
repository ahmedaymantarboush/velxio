import { describe, expect, it } from 'vitest';
import { controlAt, MIN_HIT_PX, type PartControl } from '../utils/partControlHitPad';

const mk = (left: number, top: number, w: number, h: number): PartControl => ({
  el: {} as HTMLElement,
  left,
  top,
  right: left + w,
  bottom: top + h,
});

describe('part control hit pad', () => {
  const spk = mk(100, 100, 8, 4); // the SPK button at 34% zoom
  it('claims a press a few px outside a tiny control', () => {
    const h = controlAt([spk], 104 + 5, 102 + 5);
    expect(h?.control).toBe(spk);
    expect(h?.padded).toBe(true);
  });
  it('gives at least MIN_HIT_PX in each direction', () => {
    expect(controlAt([spk], 104 + MIN_HIT_PX / 2 - 0.1, 102)).not.toBeNull();
    expect(controlAt([spk], 104 + MIN_HIT_PX / 2 + 0.1, 102)).toBeNull();
    expect(controlAt([spk], 104, 102 + MIN_HIT_PX / 2 + 0.1)).toBeNull();
  });
  it('a press on the control itself is not padded', () => {
    expect(controlAt([spk], 104, 102)?.padded).toBe(false);
  });
  it('never takes a press that lands on a neighbour\'s own box', () => {
    const a = mk(100, 100, 8, 4);
    const b = mk(110, 100, 8, 4);
    expect(controlAt([a, b], 114, 102)?.control).toBe(b);
  });
  it('overlapping pads split at the nearer centre, so no target overlaps', () => {
    const a = mk(100, 100, 8, 4);
    const b = mk(112, 100, 8, 4);
    expect(controlAt([a, b], 107.5, 102)?.control).toBe(a);
    expect(controlAt([a, b], 112.5, 102)?.control).toBe(b);
  });
  it('a big control gets no extra pad', () => {
    const big = mk(0, 0, 40, 30);
    expect(controlAt([big], 45, 15)).toBeNull();
  });
});
