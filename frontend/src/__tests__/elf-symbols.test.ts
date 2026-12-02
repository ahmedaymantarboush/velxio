/**
 * elfFunctionSymbols / functionAt against the real fixture ELFs
 * (esp32s3-i2s-fixtures/out/gpio_toggle.elf is a full ESP-IDF app).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { elfFunctionSymbols, functionAt } from '../utils/elfSymbols';

const OUT = resolve(__dirname, '../../../esp32s3-i2s-fixtures/out');
const have = existsSync(resolve(OUT, 'gpio_toggle.elf'));
const d = describe.skipIf(!have);

d('elfFunctionSymbols (real ESP-IDF build)', () => {
  const syms = elfFunctionSymbols(new Uint8Array(readFileSync(resolve(OUT, 'gpio_toggle.elf'))));

  it('finds the sketch entry points at their linked addresses', () => {
    const appMain = syms.find((s) => s.name === 'app_main');
    expect(appMain).toBeDefined();
    expect(appMain!.addr).toBe(0x42008f9c); // matches readelf on the fixture
    expect(appMain!.size).toBe(280);
  });

  it('returns an address-sorted list', () => {
    for (let i = 1; i < syms.length; i++) {
      expect(syms[i].addr).toBeGreaterThanOrEqual(syms[i - 1].addr);
    }
  });

  it('names the function an address stopped in', () => {
    expect(functionAt(syms, 0x42008f9c)?.name).toBe('app_main');
    expect(functionAt(syms, 0x42008f9c + 40)?.name).toBe('app_main');
    // One past the end of app_main belongs to the next function (or nothing)
    expect(functionAt(syms, 0x42008f9c + 280)?.name).not.toBe('app_main');
  });

  it('returns null below the first symbol', () => {
    expect(functionAt(syms, 0x100)).toBeNull();
  });
});

describe('elfFunctionSymbols (bad input)', () => {
  it('returns [] for non-ELF bytes', () => {
    expect(elfFunctionSymbols(new Uint8Array([1, 2, 3, 4]))).toEqual([]);
    expect(elfFunctionSymbols(new Uint8Array(0))).toEqual([]);
  });
});
