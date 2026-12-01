import { describe, it, expect } from 'vitest';
import { effectiveBoardOptions } from '../types/boardOptions';

describe('PSRAM mode feeding start_esp32', () => {
  it('opi stays opi on the S3', () => {
    expect(effectiveBoardOptions('esp32-s3', { psram: 'opi' }).psram).toBe('opi');
  });
  it('opi is downgraded on a plain ESP32, so it never asks for octal', () => {
    expect(effectiveBoardOptions('esp32', { psram: 'opi' }).psram).toBe('enabled');
  });
  it('default boards stay disabled', () => {
    expect(effectiveBoardOptions('esp32-s3', null).psram).not.toBe('opi');
  });
});
