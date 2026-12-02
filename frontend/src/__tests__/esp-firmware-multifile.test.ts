/**
 * readFirmwareParts: an idf.py build's file set (bootloader + partitions +
 * app + flasher_args.json + .elf) → one merged program + symbols.
 * Uses the real ledc_motor fixture app and elf.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { readFirmwareParts } from '../utils/firmwareLoader';
import { elfFunctionSymbols } from '../utils/elfSymbols';

const OUT = resolve(__dirname, '../../../esp32s3-i2s-fixtures/out');
const have = existsSync(resolve(OUT, 'ledc_motor.app.bin')) && existsSync(resolve(OUT, 'ledc_motor.elf'));
const d = describe.skipIf(!have);

const fileOf = (name: string, bytes: Uint8Array | string) =>
  new File([typeof bytes === 'string' ? bytes : (bytes as BlobPart)], name);

const bootloader = () => {
  const b = new Uint8Array(0x7000).fill(0xff);
  b[0] = 0xe9;
  return fileOf('bootloader.bin', b);
};
const ptable = () => {
  const b = new Uint8Array(0xc00);
  b[0] = 0xaa; b[1] = 0x50;
  return fileOf('partition-table.bin', b);
};
const app = () => fileOf('ledc_motor.bin', new Uint8Array(readFileSync(resolve(OUT, 'ledc_motor.app.bin'))));
const flasherArgs = () =>
  fileOf('flasher_args.json', JSON.stringify({
    flash_files: { '0x0': 'bootloader/bootloader.bin', '0x8000': 'partition_table/partition-table.bin', '0x10000': 'ledc_motor.bin' },
  }));

d('readFirmwareParts (ESP32-S3, real app + elf)', () => {
  it('merges a full idf build set by name-guessed offsets', async () => {
    const r = await readFirmwareParts([app(), ptable(), bootloader()], 'esp32-s3-cam');
    expect(r.lines).toHaveLength(3);
    expect(r.message).toMatch(/3 firmware files merged/);
    expect(r.program.length).toBeGreaterThan(0);
  });

  it('takes offsets from a flasher_args.json among the files', async () => {
    // Names that guess nothing: only flasher_args can place them.
    const bl = fileOf('stage1.out', (() => { const b = new Uint8Array(0x7000).fill(0xff); b[0] = 0xe9; return b; })());
    const pt = fileOf('pt.out', (() => { const b = new Uint8Array(0xc00); b[0] = 0xaa; b[1] = 0x50; return b; })());
    const ap = fileOf('app.out', new Uint8Array(readFileSync(resolve(OUT, 'ledc_motor.app.bin'))));
    const fa = fileOf('flasher_args.json', JSON.stringify({
      flash_files: { '0x0': 'a/stage1.out', '0x8000': 'a/pt.out', '0x10000': 'a/app.out' },
    }));
    const r = await readFirmwareParts([ap, pt, bl, fa], 'esp32-s3-cam');
    expect(r.lines).toHaveLength(3);
  });

  it('reads debug symbols from the build .elf in the set', async () => {
    const elf = fileOf('ledc_motor.elf', new Uint8Array(readFileSync(resolve(OUT, 'ledc_motor.elf'))));
    const r = await readFirmwareParts([app(), ptable(), bootloader(), elf], 'esp32-s3-cam');
    expect(r.symbols.length).toBeGreaterThan(100);
    expect(r.symbols.find((s) => s.name === 'app_main')).toBeDefined();
    expect(r.lines).toHaveLength(3); // elf is not a flash part
  });

  it('names the file when no offset is known', async () => {
    const mystery = fileOf('mystery.dat', new Uint8Array(64));
    await expect(readFirmwareParts([app(), ptable(), bootloader(), mystery], 'esp32-s3-cam'))
      .rejects.toThrow(/mystery\.dat/);
  });

  it('honours the UI offset override over the guess', async () => {
    const r = await readFirmwareParts([app(), ptable(), bootloader()], 'esp32-s3-cam', {
      'ledc_motor.bin': 0x10000,
    });
    expect(r.lines).toHaveLength(3);
  });

  it('refuses a hex file among the parts', async () => {
    const hex = fileOf('firmware.hex', ':100000000C945C000C946E000C946E000C946E00CA\n:00000001FF\n');
    await expect(readFirmwareParts([hex, app(), ptable(), bootloader()], 'esp32-s3-cam'))
      .rejects.toThrow(/Intel HEX/);
  });
});

d('planFirmwareParts (preview for the multi-file upload UI)', () => {
  it('resolves roles and name-guessed offsets per file', async () => {
    const { planFirmwareParts } = await import('../utils/firmwareLoader');
    const plan = await planFirmwareParts([app(), ptable(), bootloader()], 'esp32-s3-cam');
    expect(plan).toHaveLength(3);
    const byName = Object.fromEntries(plan.map((p) => [p.name, p]));
    expect(byName['bootloader.bin']).toMatchObject({ role: 'bin', offset: 0x0, offsetSource: 'guess' });
    expect(byName['partition-table.bin']).toMatchObject({ role: 'bin', offset: 0x8000, offsetSource: 'guess' });
    expect(byName['ledc_motor.bin']).toMatchObject({ role: 'bin', offset: 0x10000, offsetSource: 'guess' });
  });

  it('prefers flasher_args offsets and flags json/elf/hex roles', async () => {
    const { planFirmwareParts } = await import('../utils/firmwareLoader');
    const elf = fileOf('ledc_motor.elf', new Uint8Array(readFileSync(resolve(OUT, 'ledc_motor.elf'))));
    const odd = fileOf('stage1.out', (() => { const b = new Uint8Array(0x100); b[0] = 0xe9; return b; })());
    const hex = fileOf('firmware.hex', ':100000000C945C000C946E000C946E000C946E00CA\n:00000001FF\n');
    const fa = fileOf('flasher_args.json', JSON.stringify({ flash_files: { '0x2000': 'x/stage1.out' } }));
    const plan = await planFirmwareParts([odd, elf, hex, fa], 'esp32-s3-cam');
    const byName = Object.fromEntries(plan.map((p) => [p.name, p]));
    expect(byName['stage1.out']).toMatchObject({ role: 'bin', offset: 0x2000, offsetSource: 'flasher_args' });
    expect(byName['flasher_args.json'].role).toBe('flasher_args');
    expect(byName['ledc_motor.elf'].role).toBe('elf');
    expect(byName['ledc_motor.elf'].symbolCount).toBeGreaterThan(100);
    expect(byName['firmware.hex'].role).toBe('hex');
  });

  it('leaves offset null when nothing can place the file', async () => {
    const { planFirmwareParts } = await import('../utils/firmwareLoader');
    const mystery = fileOf('mystery.dat', new Uint8Array(64));
    const plan = await planFirmwareParts([mystery], 'esp32-s3-cam');
    expect(plan[0]).toMatchObject({ role: 'bin', offset: null, offsetSource: null });
  });

  it('rejects non-ESP32 boards', async () => {
    const { planFirmwareParts } = await import('../utils/firmwareLoader');
    await expect(planFirmwareParts([app()], 'arduino-uno')).rejects.toThrow(/ESP32/);
  });
});
