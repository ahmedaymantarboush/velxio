import { describe, it, expect } from 'vitest';
import { componentStateRows, hasLiveValue } from '../utils/componentStateRows';

const parts = [
  { id: 'led1', type: 'led', properties: { label: 'Status LED', state: '1', color: 'red', x: 10, y: 20 } },
  { id: 'buzz1', type: 'buzzer', properties: { state: '0' } },
  { id: 'r1', type: 'resistor', properties: { value: '', resistance: '220' } },
  { id: 'lcd1', type: 'lcd1602', properties: { text: 'hello' } },
];

describe('componentStateRows', () => {
  it('keeps a live zero and reports no live value as null', () => {
    const rows = componentStateRows(parts);
    const buzz = rows.find((r) => r.id === 'buzz1')!;
    const led = rows.find((r) => r.id === 'led1')!;
    expect(led.state).toEqual({ key: 'state', value: '1' });
    // zero is a value, not an absence
    expect(buzz.state).toEqual({ key: 'state', value: '0' });
    expect(hasLiveValue(buzz)).toBe(true);
  });

  it('reports null for a part nothing writes to', () => {
    const rows = componentStateRows(parts);
    const lcd = rows.find((r) => r.id === 'lcd1')!;
    expect(lcd.state).toBeNull();
    expect(hasLiveValue(lcd)).toBe(false);
    // an empty value key is an empty property, not a live zero
    const res = rows.find((r) => r.id === 'r1')!;
    expect(res.state).toBeNull();
    expect(res.fields.find((f) => f.key === 'resistance')?.value).toBe('220');
  });

  it('drops layout properties and keeps the live key out of the detail list', () => {
    const led = componentStateRows(parts).find((r) => r.id === 'led1')!;
    const keys = led.fields.map((f) => f.key);
    expect(keys).toEqual(['color']);
    expect(led.label).toBe('Status LED');
  });

  it('follows the parts it is given, so a deleted part leaves no row', () => {
    const again = componentStateRows(parts.filter((p) => p.id !== 'led1'));
    expect(again.map((r) => r.id)).toEqual(['buzz1', 'lcd1', 'r1']);
  });
});
