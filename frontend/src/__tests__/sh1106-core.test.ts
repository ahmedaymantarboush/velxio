/**
 * SH1106 chip rules, one row per datasheet statement (SH1106 rev 1.1,
 * "132 X 64 Dot Matrix OLED/PLED Segment/Common Driver with Controller").
 * Every row drives the model through its I2C wrapper, the way a driver does.
 */
import { describe, it, expect } from 'vitest';
import { SH1106Core, VirtualSH1106 } from '../simulation/parts/Sh1106Part';

function panel() {
  const el = { imageData: { width: 128, height: 64, data: new Uint8ClampedArray(128 * 64 * 4) }, redraw() {} };
  const dev = new VirtualSH1106(0x3c, el as unknown as HTMLElement);
  const cmd = (...bytes: number[]) => {
    dev.writeByte(0x00);
    bytes.forEach((b) => dev.writeByte(b));
    dev.stop();
  };
  const data = (...bytes: number[]) => {
    dev.writeByte(0x40);
    bytes.forEach((b) => dev.writeByte(b));
    dev.stop();
  };
  const p = dev.panel;
  return { dev, p, cmd, data, el };
}
const on = (m: SH1106Core, x: number, y: number) => m.glass()[y * 128 + x] === 1;

describe('SH1106 model', () => {
  it('reset: display off, contrast 0x80, ADC 0, start line 0, DC-DC on, column 0, page 0', () => {
    const { p } = panel();
    expect([p.displayOn, p.contrast, p.adc, p.startLine, p.dcdcOn, p.col, p.page]).toEqual([false, 0x80, false, 0, true, 0, 0]);
  });

  it('RAM is 132 columns wide and the counter stops at 131 instead of wrapping or changing page', () => {
    const { p, cmd, data } = panel();
    cmd(0xb2, 0x00, 0x10);
    data(...new Array(140).fill(0xff));
    expect(p.page).toBe(2);
    expect(p.col).toBe(131);
    expect(p.ram[2 * 132 + 131]).toBe(0xff);
    expect(p.ram[3 * 132]).toBe(0); // nothing spilled into page 3
    expect(p.ram[2 * 132]).toBe(0xff);
  });

  it('column set by 0x0n / 0x1n nibbles; page by 0xBn', () => {
    const { p, cmd } = panel();
    cmd(0xb5, 0x05, 0x12);
    expect([p.page, p.col]).toEqual([5, 0x25]);
  });

  it('there is no memory-mode or window command: 0x20 0x00 0x21 .. are not parsed as such', () => {
    const { p, cmd, data } = panel();
    cmd(0x20, 0x00); // horizontal mode on an SSD1306; not an SH1106 command
    cmd(0xb0, 0x02, 0x10);
    data(1, 2, 3);
    data(4);
    expect(Array.from(p.ram.slice(2, 7))).toEqual([1, 2, 3, 4, 0]);
    expect(p.page).toBe(0); // page addressing: still page 0, never auto-advances
  });

  it('parameter bytes are swallowed: 0xAD 0x8B, 0xD5 0x80, 0xD9 0xF1, 0xDA 0x12 do not act as page/column/start-line commands', () => {
    const { p, cmd } = panel();
    cmd(0xb3, 0x07, 0x11);
    cmd(0xd5, 0x40, 0xa8, 0x3f, 0xd3, 0x1f, 0xd9, 0xb2, 0xda, 0x12, 0xdb, 0x35, 0x81, 0x7c);
    expect([p.page, p.col, p.startLine]).toEqual([3, 0x17, 0]);
    expect([p.clockDiv, p.multiplex, p.displayOffset, p.precharge, p.comPads, p.vcomh, p.contrast]).toEqual([
      0x40, 0x3f, 0x1f, 0xb2, 0x12, 0x35, 0x7c,
    ]);
  });

  it('the two leading RAM columns are off glass: with ADC 1 a pixel in column 0 or 1 is never lit', () => {
    const { p, cmd, data } = panel();
    cmd(0xa1, 0xc8, 0xaf, 0xb0, 0x00, 0x10);
    data(0xff, 0xff);
    expect(p.glass().reduce((a, b) => a + b, 0)).toBe(0);
  });

  it('ADC 1 + 0xC8: RAM (page 0, column 2, bit 0) is glass (0, 0); column 129 is glass x = 127', () => {
    const { p, cmd, data } = panel();
    cmd(0xa1, 0xc8, 0xaf, 0xb0, 0x02, 0x10);
    data(0x01);
    cmd(0xb0, 0x01, 0x18);
    data(0x01);
    expect(on(p, 0, 0)).toBe(true);
    expect(on(p, 127, 0)).toBe(true);
    expect(p.glass().reduce((a, b) => a + b, 0)).toBe(2);
  });

  it('ADC 0 (0xA0) mirrors: column 129 is glass x = 0 and column 2 is glass x = 127', () => {
    const { p, cmd, data } = panel();
    cmd(0xa0, 0xc8, 0xaf, 0xb0, 0x01, 0x18);
    data(0x01);
    expect(on(p, 0, 0)).toBe(true);
    expect(on(p, 127, 0)).toBe(false);
  });

  it('display off keeps RAM and shows nothing; display on shows it again', () => {
    const { p, cmd, data } = panel();
    cmd(0xa1, 0xc8, 0xb0, 0x02, 0x10);
    data(0xff);
    expect(p.glass().reduce((a, b) => a + b, 0)).toBe(0); // reset state is display off
    cmd(0xaf);
    expect(p.glass().reduce((a, b) => a + b, 0)).toBe(8);
    cmd(0xae);
    expect(p.glass().reduce((a, b) => a + b, 0)).toBe(0);
    expect(p.ram[2]).toBe(0xff);
  });

  it('DC-DC off (0xAD 0x8A) with the display on leaves the glass dark (datasheet Table 8: external VPP needed)', () => {
    const { p, cmd, data } = panel();
    cmd(0xa1, 0xc8, 0xb0, 0x02, 0x10);
    data(0xff);
    cmd(0xad, 0x8a, 0xaf);
    expect(p.glass().reduce((a, b) => a + b, 0)).toBe(0);
    cmd(0xad, 0x8b);
    expect(p.glass().reduce((a, b) => a + b, 0)).toBe(8);
  });

  it('entire display on (0xA5) lights everything; inverse (0xA7) lights the zeros', () => {
    const { p, cmd } = panel();
    cmd(0xaf, 0xa5);
    expect(p.glass().reduce((a, b) => a + b, 0)).toBe(128 * 64);
    cmd(0xa4, 0xa7);
    expect(p.glass().reduce((a, b) => a + b, 0)).toBe(128 * 64);
  });

  it('read-modify-write: 0xE0 stops the column moving on reads, 0xEE returns it to where it started', () => {
    const { p, cmd, data } = panel();
    cmd(0xb0, 0x04, 0x10);
    cmd(0xe0);
    data(1, 2, 3);
    expect(p.col).toBe(7);
    cmd(0xee);
    expect(p.col).toBe(4);
  });

  it('control byte: Co=1 means one data byte then another control byte; Co=0 means all the rest is data', () => {
    const { dev, p } = panel();
    // 0x80 0xB1 (cmd page 1), 0x40 data..., Co=0 data stream
    [0x80, 0xb1, 0x80, 0x02, 0x80, 0x10].forEach((b) => dev.writeByte(b));
    dev.stop();
    expect([p.page, p.col]).toEqual([1, 2]);
    [0x40, 0xaa, 0xbb].forEach((b) => dev.writeByte(b));
    dev.stop();
    expect(Array.from(p.ram.slice(132 + 2, 132 + 4))).toEqual([0xaa, 0xbb]);
  });

  it('Read Status returns the ON/OFF flag in D6 (high while the display is off), BUSY never set', () => {
    const { dev, cmd } = panel();
    dev.writeByte(0x00); // control: command stream, then a read phase
    expect(dev.readByte()).toBe(0x40);
    dev.stop();
    cmd(0xaf);
    dev.writeByte(0x00);
    expect(dev.readByte()).toBe(0x00);
    dev.stop();
  });

  it('Read Display Data needs one dummy read after the column is set', () => {
    const { dev, p, cmd, data } = panel();
    cmd(0xb0, 0x00, 0x10);
    data(0x11, 0x22);
    cmd(0xb0, 0x00, 0x10);
    dev.writeByte(0x40);
    expect([dev.readByte(), dev.readByte(), dev.readByte()]).toEqual([0, 0x11, 0x22]);
    dev.stop();
    expect(p.col).toBe(2);
  });

  it('contrast below the reset value dims the glass; at or above it paints full', () => {
    const { p, cmd } = panel();
    cmd(0x81, 0xff);
    expect(p.brightness()).toBe(1);
    cmd(0x81, 0x00);
    expect(p.brightness()).toBeCloseTo(0.3);
  });
});
