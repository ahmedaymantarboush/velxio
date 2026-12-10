import { describe, it, expect } from 'vitest';
import { formatPinFunction, pinoutRows } from '../utils/pinoutRows';

const pads = [
  { pin: 0, label: 'RX' },
  { pin: 1, label: 'TX' },
  { pin: 13, label: 'D13' },
  { pin: 4, label: 'GP4' },
];

const components = [
  { id: 'led1', type: 'led', properties: { label: 'Status LED' } },
  { id: 'r1', type: 'resistor', properties: {} },
];
const boards = [{ id: 'uno', boardKind: 'arduino-uno', name: 'Board 1' }];

const wires = [
  // a pad wired to a part
  { start: { componentId: 'uno', pinName: 'D13' }, end: { componentId: 'led1', pinName: 'A' } },
  // a pad wired to another board
  { start: { componentId: 'uno', pinName: 'TX' }, end: { componentId: 'pico', pinName: 'GP1' } },
  // a pad wired to something that is not a part or a board
  { start: { componentId: 'uno', pinName: 'RX' }, end: { componentId: 'ghost-node', pinName: 'P1' } },
  // a wire between two other things: not this board's business
  { start: { componentId: 'led1', pinName: 'K' }, end: { componentId: 'r1', pinName: '1' } },
];

const rows = pinoutRows({
  boardId: 'uno',
  pads,
  functionsFor: (pin) => (pin === 1 ? [{ bus: 'uart', unit: 0, signal: 'tx' } as any] : []),
  components,
  boards: [...boards, { id: 'pico', boardKind: 'raspberry-pi-pico' }],
  wires,
});

const row = (label: string) => rows.find((r) => r.label === label)!;

describe('pinoutRows', () => {
  it('names a part a pad is wired to', () => {
    expect(row('D13').targets).toEqual([{ kind: 'part', text: 'Status LED A' }]);
  });

  it('names another board a pad is wired to', () => {
    expect(row('TX').targets).toEqual([{ kind: 'board', text: 'raspberry-pi-pico GP1' }]);
  });

  it('says what an unresolvable endpoint is instead of showing it as unconnected', () => {
    expect(row('RX').targets).toEqual([{ kind: 'unknown', text: 'ghost-node P1' }]);
    // and it is not the same row as a pad with nothing on it
    expect(row('GP4').targets).toEqual([]);
  });

  it('reports the bus function the pin table states, and nothing where it states none', () => {
    expect(row('TX').functions).toEqual(['UART0 TX']);
    expect(row('D13').functions).toEqual([]);
    expect(formatPinFunction({ bus: 'spi', unit: 2, signal: 'miso' } as any)).toBe('SPI2 MISO');
  });

  it('follows the wires it is given, so a removed wire empties the row', () => {
    const after = pinoutRows({
      boardId: 'uno',
      pads,
      functionsFor: () => [],
      components,
      boards,
      wires: wires.filter((w) => w.start.pinName !== 'D13'),
    });
    expect(after.find((r) => r.label === 'D13')!.targets).toEqual([]);
  });
});
