import { describe, expect, it } from 'vitest';
import { resolveAddress, filterSymbols, hexdumpRows } from '../utils/debugView';

const fn = [{ name: 'app_main', addr: 0x42008f9c, size: 40 }];
const data = [{ name: 'xTickCount', addr: 0x3fc95888, size: 4 }, { name: 'buf', addr: 0x3fc90000, size: 1024 }];

describe('resolveAddress', () => {
  it('reads hex, names and name+offset', () => {
    expect(resolveAddress('0x3fc95888', fn, data)).toEqual({ addr: 0x3fc95888, label: '0x3fc95888' });
    expect(resolveAddress('3fc95888', fn, data)?.addr).toBe(0x3fc95888);
    expect(resolveAddress('xTickCount', fn, data)).toEqual({ addr: 0x3fc95888, label: 'xTickCount', size: 4 });
    expect(resolveAddress('buf+0x10', fn, data)).toEqual({ addr: 0x3fc90010, label: 'buf+0x10', size: undefined });
    expect(resolveAddress('app_main', fn, data)?.addr).toBe(0x42008f9c);
    expect(resolveAddress('nope', fn, data)).toBeNull();
    expect(resolveAddress('', fn, data)).toBeNull();
  });
});
describe('filterSymbols', () => {
  it('puts prefix matches first and searches the whole list', () => {
    const l = [{ name: 'a_read', addr: 1, size: 1 }, { name: 'read_x', addr: 2, size: 1 }, { name: 'zzz', addr: 3, size: 1 }];
    expect(filterSymbols(l, 'read').map((s) => s.name)).toEqual(['read_x', 'a_read']);
  });
});
describe('hexdumpRows', () => {
  it('splits rows, flags changed bytes and prints ascii', () => {
    const now = new Uint8Array(20).fill(0x41);
    const prev = new Uint8Array(20).fill(0x41); prev[17] = 0;
    const rows = hexdumpRows(now, 0x3fc90000, prev);
    expect(rows).toHaveLength(2);
    expect(rows[1].addr).toBe(0x3fc90010);
    expect(rows[1].changed).toEqual([false, true, false, false]);
    expect(rows[0].ascii).toBe('A'.repeat(16));
  });
});
