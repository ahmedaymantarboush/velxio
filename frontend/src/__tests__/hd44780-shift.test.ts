/**
 * Display and cursor shift (0x10 family) and autoscroll on the HD44780 decoder.
 * Expected cells come from the datasheet rule: a display shift moves the window
 * over DDRAM, it never moves DDRAM contents, and Clear / Return home undo it.
 */
import { describe, it, expect } from 'vitest';
import { HD44780Decoder } from '../simulation/HD44780Decoder';

function send(d: HD44780Decoder, byte: number, rs: boolean) {
  for (const nib of [byte >> 4, byte & 0x0f]) {
    const b = (nib << 4) | 0x08 | (rs ? 1 : 0);
    d.feedPCF8574Byte(b | 0x04);
    d.feedPCF8574Byte(b);
  }
}
const cmd = (d: HD44780Decoder, c: number) => send(d, c, false);
const text = (d: HD44780Decoder, s: string) => [...s].forEach((ch) => send(d, ch.charCodeAt(0), true));
const row = (d: HD44780Decoder, r: number, cols = 16) =>
  String.fromCharCode(...d.snapshot().characters.slice(r * cols, (r + 1) * cols));

function lcd(cols = 16, rows = 2) {
  const d = new HD44780Decoder({ cols, rows });
  cmd(d, 0x33); cmd(d, 0x32); cmd(d, 0x28); cmd(d, 0x0c); cmd(d, 0x06); cmd(d, 0x01);
  return d;
}

describe('HD44780 display shift', () => {
  it('shift left moves the visible text left by one cell', () => {
    const d = lcd();
    text(d, 'HELLO');
    cmd(d, 0x18);
    expect(row(d, 0)).toBe('ELLO' + ' '.repeat(12));
    cmd(d, 0x18);
    expect(row(d, 0)).toBe('LLO' + ' '.repeat(13));
  });

  it('shift right moves it right, and shifting back restores it', () => {
    const d = lcd();
    text(d, 'HELLO');
    cmd(d, 0x1c);
    expect(row(d, 0)).toBe(' HELLO' + ' '.repeat(10));
    cmd(d, 0x18);
    expect(row(d, 0)).toBe('HELLO' + ' '.repeat(11));
  });

  it('shifts both lines together and keeps each line on its own 40 cells', () => {
    const d = lcd();
    text(d, 'TOP');
    cmd(d, 0xc0); text(d, 'BOTTOM');
    cmd(d, 0x18);
    expect(row(d, 0)).toBe('OP' + ' '.repeat(14));
    expect(row(d, 1)).toBe('OTTOM' + ' '.repeat(11));
    // Shifting right past the start brings in the far end of the same line (blank), not the other line.
    cmd(d, 0x1c); cmd(d, 0x1c);
    expect(row(d, 0)).toBe(' ' + 'TOP' + ' '.repeat(12));
  });

  it('wraps after 40 cells in two-line mode', () => {
    const d = lcd();
    text(d, 'ABC');
    for (let i = 0; i < 40; i++) cmd(d, 0x18);
    expect(row(d, 0)).toBe('ABC' + ' '.repeat(13));
  });

  it('a 20x4 display shifts rows 3 and 4 with rows 1 and 2', () => {
    const d = lcd(20, 4);
    cmd(d, 0x80 | 0x14); text(d, 'THIRD');
    cmd(d, 0x18);
    expect(row(d, 2, 20)).toBe('HIRD' + ' '.repeat(16));
  });

  it('Return home and Clear put the window back', () => {
    const d = lcd();
    text(d, 'HELLO');
    cmd(d, 0x18); cmd(d, 0x18);
    cmd(d, 0x02);
    expect(row(d, 0)).toBe('HELLO' + ' '.repeat(11));
    cmd(d, 0x18);
    cmd(d, 0x01);
    text(d, 'X');
    expect(row(d, 0)).toBe('X' + ' '.repeat(15));
  });

  it('does not move DDRAM: text written while shifted lands under the shifted window', () => {
    const d = lcd();
    cmd(d, 0x18); cmd(d, 0x18); // window starts at cell 2
    cmd(d, 0x80); text(d, 'AB');  // DDRAM 0 and 1, now off screen to the left
    expect(row(d, 0)).toBe(' '.repeat(16));
    cmd(d, 0x02);
    expect(row(d, 0)).toBe('AB' + ' '.repeat(14));
  });
});

describe('HD44780 one-line mode', () => {
  it('wraps after 80 cells, not 40', () => {
    const d = new HD44780Decoder({ cols: 16, rows: 1, rowOffsets: [0] });
    cmd(d, 0x33); cmd(d, 0x32); cmd(d, 0x20); cmd(d, 0x0c); cmd(d, 0x06); cmd(d, 0x01); // N=0
    text(d, 'ABC');
    for (let i = 0; i < 40; i++) cmd(d, 0x18);
    expect(row(d, 0)).toBe(' '.repeat(16)); // 40 cells on: still inside the 80-cell line
    for (let i = 0; i < 40; i++) cmd(d, 0x18);
    expect(row(d, 0)).toBe('ABC' + ' '.repeat(13)); // 80 cells on: back where it started
  });
});

describe('HD44780 cursor move and autoscroll', () => {
  it('cursor move changes the address, not the text', () => {
    const d = lcd();
    text(d, 'AB');
    cmd(d, 0x10); // cursor left
    expect(d.snapshot().cursorCol).toBe(1);
    cmd(d, 0x14); cmd(d, 0x14); // right x2
    expect(d.snapshot().cursorCol).toBe(3);
    expect(row(d, 0)).toBe('AB' + ' '.repeat(14));
  });

  it('autoscroll (entry mode S=1) shifts the window by one per character', () => {
    const d = lcd();
    cmd(d, 0x07); // I/D=1, S=1
    cmd(d, 0x80 | 15);
    text(d, 'ABC');
    // Each write lands at column 15, then the window moves left once, so
    // the text ends at column 14 and the cursor stays at column 15.
    expect(row(d, 0).slice(-4)).toBe('ABC ');
    expect(d.snapshot().cursorCol).toBe(15);
  });

  it('cursor column follows the window when it shifts', () => {
    const d = lcd();
    text(d, 'HELLO');
    cmd(d, 0x18);
    expect(d.snapshot().cursorCol).toBe(4);
  });
});
