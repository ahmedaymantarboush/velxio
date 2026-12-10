/**
 * The serial plotter's parser and ring buffer.
 *
 * These are the two places a plot can lie: a number picked out of prose, or a
 * sample attributed to the wrong series after one line printed fewer values
 * than the last. Both are covered here, along with the diagnostic lines we
 * append ourselves, which must never plot.
 */
import { describe, expect, it } from 'vitest';
import {
  ANNOTATION_PREFIX,
  DEFAULT_CAPACITY,
  MAX_SERIES,
  PlotBuffer,
  parsePlotValues,
} from '../utils/serialPlot';

describe('parsePlotValues', () => {
  it('reads one value per line', () => {
    expect(parsePlotValues('23.5')).toEqual([23.5]);
    expect(parsePlotValues('  0  ')).toEqual([0]);
  });

  it('reads several values from one line in order', () => {
    expect(parsePlotValues('23.5,41.2')).toEqual([23.5, 41.2]);
    expect(parsePlotValues('t=1.5 h=40.25 p=-3')).toEqual([1.5, 40.25, -3]);
  });

  it('keeps exponents and fractions', () => {
    expect(parsePlotValues('1.2e3')).toEqual([1200]);
    expect(parsePlotValues('.5')).toEqual([0.5]);
  });

  it('returns nothing for a line with no numbers', () => {
    expect(parsePlotValues('ready')).toEqual([]);
    expect(parsePlotValues('')).toEqual([]);
    expect(parsePlotValues('   ')).toEqual([]);
  });

  it('drops the diagnostics lines we append ourselves', () => {
    // These carry hex codes and pin numbers that are not the sketch's data.
    expect(parsePlotValues(`${ANNOTATION_PREFIX} ESP_ERR_WIFI_SSID 0x300a on pin 4`)).toEqual([]);
  });
});

describe('PlotBuffer', () => {
  it('adds a series as the firmware prints more numbers', () => {
    const buffer = new PlotBuffer();
    expect(buffer.seriesCount).toBe(0);
    buffer.push([1]);
    expect(buffer.seriesCount).toBe(1);
    buffer.push([2, 3]);
    expect(buffer.seriesCount).toBe(2);
    expect(buffer.series(0)).toEqual([1, 2]);
    expect(buffer.series(1)).toEqual([3]);
  });

  it('records a gap rather than shifting later values into the wrong series', () => {
    const buffer = new PlotBuffer();
    buffer.push([1, 2]);
    buffer.push([3]);
    expect(buffer.series(0)).toEqual([1, 3]);
    expect(Number.isNaN(buffer.series(1)[1])).toBe(true);
  });

  it('keeps only the newest points', () => {
    const buffer = new PlotBuffer(3);
    for (const v of [1, 2, 3, 4, 5]) buffer.push([v]);
    expect(buffer.series(0)).toEqual([3, 4, 5]);
    expect(buffer.size).toBe(3);
  });

  it('draws at most MAX_SERIES and counts the rest', () => {
    const buffer = new PlotBuffer();
    buffer.push([1, 2, 3, 4, 5, 6]);
    expect(buffer.seriesCount).toBe(MAX_SERIES);
    expect(buffer.hiddenSeries).toBe(2);
  });

  it('reports the newest value of each series', () => {
    const buffer = new PlotBuffer();
    buffer.push([1, 2]);
    buffer.push([3, 4]);
    expect(buffer.lastValues()).toEqual([3, 4]);
  });

  it('clears back to empty', () => {
    const buffer = new PlotBuffer();
    buffer.push([1, 2]);
    buffer.clear();
    expect(buffer.seriesCount).toBe(0);
    expect(buffer.size).toBe(0);
    expect(buffer.hiddenSeries).toBe(0);
  });

  it('defaults to the documented capacity', () => {
    expect(new PlotBuffer().capacity).toBe(DEFAULT_CAPACITY);
  });
});
