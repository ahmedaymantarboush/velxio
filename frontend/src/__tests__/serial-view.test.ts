import { describe, expect, it } from 'vitest';
import { LineClock, buildSerialView, DEFAULT_VIEW } from '../utils/serialView';

describe('LineClock', () => {
  it('stamps new lines once and keeps old stamps', () => {
    const c = new LineClock();
    expect(c.update('a\nb\npar', 100)).toEqual([100, 100]);
    expect(c.update('a\nb\npartial\nc\n', 250)).toEqual([100, 100, 250, 250]);
  });
  it('restarts after a clear', () => {
    const c = new LineClock();
    c.update('a\nb\n', 100);
    expect(c.update('x\n', 300)).toEqual([300]);
    expect(c.update('', 400)).toEqual([]);
  });
  it('follows a text cut at the front', () => {
    const c = new LineClock();
    c.update('a\nb\nc\n', 100);
    expect(c.update('b\nc\nd\n', 200)).toEqual([100, 100, 200]);
  });
});

describe('buildSerialView', () => {
  const text = 'READ 1\nREAD 1\nREAD 1\nI2S underrun\nREAD 2\npart';
  const times = [1000, 1010, 1020, 1030, 1040];
  it('is the identity with default options', () => {
    expect(buildSerialView(text, times, DEFAULT_VIEW).text).toBe(text);
  });
  it('filters with include and exclude, comma means or', () => {
    expect(buildSerialView(text, times, { ...DEFAULT_VIEW, include: 'underrun' }).text).toBe('I2S underrun\n');
    expect(buildSerialView(text, times, { ...DEFAULT_VIEW, exclude: 'read' }).text).toBe('I2S underrun\npart');
    expect(buildSerialView(text, times, { ...DEFAULT_VIEW, include: 'underrun, read 2' }).shown).toBe(2);
  });
  it('collapses identical runs and counts them', () => {
    const r = buildSerialView(text, times, { ...DEFAULT_VIEW, collapse: true });
    expect(r.text).toBe('READ 1  (x3)\nI2S underrun\nREAD 2\npart');
    expect(r.total).toBe(5);
    expect(r.shown).toBe(3);
  });
  it('prefixes arrival time', () => {
    const r = buildSerialView('a\n', [1_700_000_000_123], { ...DEFAULT_VIEW, timestamps: true });
    expect(r.text).toMatch(/^\[\d\d:\d\d:\d\d\.123\] a\n$/);
  });
});
