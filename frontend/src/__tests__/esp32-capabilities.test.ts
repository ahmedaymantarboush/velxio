/** The Debug button is disabled only on a definite "no RISC-V library". */
import { describe, it, expect } from 'vitest';
import { debugAvailable } from '../utils/esp32Capabilities';

describe('debugAvailable', () => {
  it('Xtensa boards are never gated by the RISC-V library', () => {
    expect(debugAvailable(false, { libqemu_riscv32: '' })).toBe(true);
    expect(debugAvailable(false, null)).toBe(true);
  });
  it('a RISC-V board needs libqemu-riscv32 once the backend has answered', () => {
    expect(debugAvailable(true, { libqemu_riscv32: '' })).toBe(false);
    expect(debugAvailable(true, {})).toBe(false);
    expect(debugAvailable(true, { libqemu_riscv32: '/app/lib/libqemu-riscv32.so' })).toBe(true);
  });
  it('an unknown answer (loading, backend unreachable) leaves the button enabled', () => {
    expect(debugAvailable(true, null)).toBe(true);
  });
});
