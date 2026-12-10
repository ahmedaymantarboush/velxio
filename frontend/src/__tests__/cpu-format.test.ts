/**
 * The CPU panel's formatters. Every one of them has to answer for a value the
 * engine could not report, because a fabricated 0x00000000 PC reads like a
 * crash and a fabricated 0.0 MHz reads like a measurement.
 */
import { describe, expect, it } from 'vitest';
import { cpuStateLabel, formatCount, formatGuestTime, formatHex, formatMhz } from '../utils/cpuFormat';

describe('formatHex', () => {
  it('pads to the address width', () => {
    expect(formatHex(0x400d1234)).toBe('0x400d1234');
    expect(formatHex(0x1f, 4)).toBe('0x001f');
  });
  it('shows a dash when there is no value', () => {
    expect(formatHex(undefined)).toBe('—');
    expect(formatHex(Number.NaN)).toBe('—');
  });
});

describe('formatCount', () => {
  it('groups long counts', () => {
    expect(formatCount(1234567)).toBe('1,234,567');
  });
  it('shows a dash when there is no value', () => {
    expect(formatCount(undefined)).toBe('—');
  });
});

describe('formatMhz', () => {
  it('reads Hz as MHz to one decimal', () => {
    expect(formatMhz(16_000_000)).toBe('16.0 MHz');
    expect(formatMhz(240_000_000)).toBe('240.0 MHz');
  });
  it('shows a dash for a clock that is missing or zero', () => {
    expect(formatMhz(undefined)).toBe('—');
    expect(formatMhz(0)).toBe('—');
  });
});

describe('formatGuestTime', () => {
  it('reads nanoseconds as seconds', () => {
    expect(formatGuestTime(1_500_000_000)).toBe('1.500 s');
  });
  it('shows a dash when there is no value', () => {
    expect(formatGuestTime(undefined)).toBe('—');
    expect(formatGuestTime(-1)).toBe('—');
  });
});

describe('cpuStateLabel', () => {
  it('says no engine rather than running when nothing is registered', () => {
    expect(cpuStateLabel(false, true)).toBe('no-engine');
    expect(cpuStateLabel(false, false)).toBe('no-engine');
  });
  it('follows the engine-backed run flag otherwise', () => {
    expect(cpuStateLabel(true, true)).toBe('running');
    expect(cpuStateLabel(true, false)).toBe('stopped');
  });
});
