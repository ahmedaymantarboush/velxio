/**
 * Which ESP32 boards the QEMU gdbstub debug panel works on, and how the panel
 * reads their registers.
 *
 * Both architectures were checked against the real libqemu with a halted
 * guest: pause / step / continue / breakpoints / memory reads all answer.
 * They differ only in the `g` (read all registers) reply:
 *
 *   Xtensa (ESP32, ESP32-S3): register 0 is the PC.
 *   RISC-V (ESP32-C3, RV32IMC): x0..x31 come first and the PC is register 32
 *     (33 registers, 4 bytes each). Reading register 0 there gives x0, which
 *     is always zero, so the panel would show "PC 0x00000000".
 *
 * ESP32-C3 on the cached libqemu-riscv32: reset vector 0x40000000, 3 single
 * steps advanced the PC by 4 each, a breakpoint on the app entry
 * (0x403cbf10) stopped with SIGTRAP and PC == 0x403cbf10, Ctrl-C after a
 * continue answered SIGINT (T02).
 */
import type { BoardKind } from '../types/board';

const XTENSA_KINDS: ReadonlySet<string> = new Set([
  'esp32',
  'esp32-s3',
  'esp32-s3-cam',
  'esp32-cam',
  'esp32-devkit-c-v4',
  'wemos-lolin32-lite',
  'xiao-esp32-s3',
  'arduino-nano-esp32',
]);

const RISCV_KINDS: ReadonlySet<string> = new Set([
  'esp32-c3',
  'xiao-esp32-c3',
  'aitewinrobot-esp32c3-supermini',
]);

export function isRiscvEsp32Kind(kind: BoardKind | undefined): boolean {
  return !!kind && RISCV_KINDS.has(kind);
}

export function isDebuggableEsp32Kind(kind: BoardKind | undefined): boolean {
  return !!kind && (XTENSA_KINDS.has(kind) || RISCV_KINDS.has(kind));
}

/** Index of the PC in the 'g' reply: 0 on Xtensa, 32 on RISC-V. */
export function rspPcIndex(riscv: boolean): number {
  return riscv ? 32 : 0;
}

/** Name the panel shows for register `i` of the 'g' reply. */
export function rspRegisterName(i: number, riscv: boolean): string {
  if (!riscv) return `r${i}`;
  return i === 32 ? 'pc' : `x${i}`;
}
