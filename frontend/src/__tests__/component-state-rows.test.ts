import { describe, it, expect } from 'vitest';
import { componentStateRows, hasLiveValue, propertyMeta, unitFromPropertyMeta } from '../utils/componentStateRows';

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
    expect(led.state).toEqual({ key: 'state', label: 'state', value: '1' });
    // zero is a value, not an absence
    expect(buzz.state).toEqual({ key: 'state', label: 'state', value: '0' });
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
    expect(led.fields[0].label).toBe('color');
    expect(led.label).toBe('Status LED');
  });

  it('follows the parts it is given, so a deleted part leaves no row', () => {
    const again = componentStateRows(parts.filter((p) => p.id !== 'led1'));
    expect(again.map((r) => r.id)).toEqual(['buzz1', 'lcd1', 'r1']);
  });
});

describe('units come from the inspector metadata, never from the key name', () => {
  const meta = {
    properties: [
      { name: 'coil_voltage', label: 'Coil voltage (V)', description: 'Nominal coil voltage (V). Contacts pull in at 75% of it' },
      { name: 'coil_resistance', label: 'Coil resistance (Ω)', description: 'Coil resistance (Ω). Sets the coil current' },
      { name: 'max', label: undefined, description: undefined },
      { name: 'note', label: 'Note', description: 'Free text' },
    ],
  };

  it('takes the unit the label states', () => {
    expect(unitFromPropertyMeta(meta, 'coil_voltage')).toBe('V');
    expect(unitFromPropertyMeta(meta, 'coil_resistance')).toBe('Ω');
  });

  it('falls back to the description, and returns null when no unit is stated', () => {
    expect(unitFromPropertyMeta({ properties: [{ name: 'power', description: 'Power rating (W)' }] }, 'power')).toBe('W');
    expect(unitFromPropertyMeta(meta, 'max')).toBeNull();
    expect(unitFromPropertyMeta(meta, 'note')).toBeNull();
    expect(unitFromPropertyMeta(undefined, 'coil_voltage')).toBeNull();
  });

  it('carries the unit onto the row field and leaves an unstated one bare', () => {
    const rows = componentStateRows(
      [{ id: 'k1', type: 'relay', properties: { coil_voltage: '5', max: '1023' } }],
      (_type, key) => propertyMeta(meta, key),
    );
    const fields = rows[0].fields;
    expect(fields.find((f) => f.key === 'coil_voltage')).toEqual({
      key: 'coil_voltage',
      label: 'Coil voltage',
      value: '5',
      unit: 'V',
    });
    // no label in the metadata: the key itself, not a prettified version of it
    expect(fields.find((f) => f.key === 'max')).toEqual({ key: 'max', label: 'max', value: '1023' });
  });
});
