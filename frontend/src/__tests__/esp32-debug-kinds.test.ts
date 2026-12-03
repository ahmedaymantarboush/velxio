/** Which boards get the debug panel, and where each architecture keeps the PC. */
import { describe, it, expect } from 'vitest';
import {
  isDebuggableEsp32Kind,
  isRiscvEsp32Kind,
  rspPcIndex,
  rspRegisterName,
} from '../utils/esp32DebugKinds';
import { parseRegisters } from '../simulation/Esp32DebugClient';

describe('esp32 debug kinds', () => {
  it('offers the panel on Xtensa and RISC-V ESP32 boards, not on others', () => {
    for (const k of ['esp32', 'esp32-s3', 'esp32-s3-cam', 'esp32-c3', 'xiao-esp32-c3',
      'aitewinrobot-esp32c3-supermini'] as const) {
      expect(isDebuggableEsp32Kind(k)).toBe(true);
    }
    expect(isDebuggableEsp32Kind('arduino-uno')).toBe(false);
    expect(isDebuggableEsp32Kind(undefined)).toBe(false);
  });

  it('knows which kinds are RISC-V', () => {
    expect(isRiscvEsp32Kind('esp32-c3')).toBe(true);
    expect(isRiscvEsp32Kind('xiao-esp32-c3')).toBe(true);
    expect(isRiscvEsp32Kind('esp32-s3')).toBe(false);
    expect(isRiscvEsp32Kind(undefined)).toBe(false);
  });

  it('reads the PC from register 32 on RISC-V and register 0 on Xtensa', () => {
    expect(rspPcIndex(false)).toBe(0);
    expect(rspPcIndex(true)).toBe(32);
    // A real C3 'g' reply: x0..x31 zero, then pc = 0x403cbf10 (little-endian),
    // captured with a breakpoint on the app entry.
    const hex = '00000000'.repeat(32) + '10bf3c40';
    const regs = parseRegisters(hex);
    expect(regs).toHaveLength(33);
    expect(regs[rspPcIndex(true)]).toBe(0x403cbf10);
    expect(regs[rspPcIndex(false)]).toBe(0); // x0: the wrong place to look
  });

  it('names RISC-V registers x0..x31 and pc', () => {
    expect(rspRegisterName(2, true)).toBe('x2');
    expect(rspRegisterName(32, true)).toBe('pc');
    expect(rspRegisterName(2, false)).toBe('r2');
  });
});
