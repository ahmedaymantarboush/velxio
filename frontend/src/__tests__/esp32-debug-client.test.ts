/** RspCodec / rspEncode / parseRegisters — the wire format of the debug panel. */
import { describe, it, expect } from 'vitest';
import { RspCodec, rspEncode, parseRegisters } from '../simulation/Esp32DebugClient';

describe('RspCodec', () => {
  it('decodes one packet and drops its checksum', () => {
    const c = new RspCodec();
    expect(c.feed(rspEncode('OK'))).toEqual(['OK']);
  });

  it('decodes packets split across feeds', () => {
    const c = new RspCodec();
    const wire = rspEncode('T05thread:01;');
    expect(c.feed(wire.subarray(0, 5))).toEqual([]);
    expect(c.feed(wire.subarray(5))).toEqual(['T05thread:01;']);
  });

  it('skips ack bytes and decodes consecutive packets', () => {
    const c = new RspCodec();
    const wire = new Uint8Array([0x2b, ...rspEncode('OK'), ...rspEncode('S05')]);
    expect(c.feed(wire)).toEqual(['OK', 'S05']);
  });

  it('ignores bytes outside a packet', () => {
    const c = new RspCodec();
    const wire = new Uint8Array([0x03, 0xaa, ...rspEncode('g123')]);
    expect(c.feed(wire)).toEqual(['g123']);
  });
});

describe('rspEncode', () => {
  it('frames with a correct checksum', () => {
    // 'c' = 0x63 → checksum 63
    expect(Array.from(rspEncode('c'))).toEqual([0x24, 0x63, 0x23, 0x36, 0x33]);
  });
});

describe('parseRegisters', () => {
  it('reads little-endian 32-bit registers from a g reply', () => {
    // reg0 = 0x42008f9c, reg1 = 0x3fce9710
    const hex = '9c8f0042' + '1097ce3f';
    const regs = parseRegisters(hex);
    expect(regs[0]).toBe(0x42008f9c);
    expect(regs[1]).toBe(0x3fce9710);
  });
});
