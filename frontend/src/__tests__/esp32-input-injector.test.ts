import { describe, expect, it } from 'vitest';
import { adcPinsFor, touchPadsFor, supportsInputInjection } from '../components/simulator/Esp32InputInjector';
import { Esp32Bridge } from '../simulation/Esp32Bridge';

describe('Esp32InputInjector pin maps', () => {
  it('S3: GPIO1-20 map to ADC channels 0-9 and 10-19', () => {
    const p = adcPinsFor('esp32-s3');
    expect(p).toHaveLength(20);
    expect(p.find((x) => x.gpio === 3)?.channel).toBe(2);
    expect(p.find((x) => x.gpio === 11)?.channel).toBe(10);
    expect(p.find((x) => x.gpio === 20)?.channel).toBe(19);
  });
  it('classic: GPIO36 is channel 0, GPIO32 is 4, GPIO27 is 10+7', () => {
    const p = adcPinsFor('esp32');
    expect(p.find((x) => x.gpio === 36)?.channel).toBe(0);
    expect(p.find((x) => x.gpio === 32)?.channel).toBe(4);
    expect(p.find((x) => x.gpio === 27)?.channel).toBe(17);
  });
  it('touch pads: S3 T1..T14 on GPIO1..14, classic T0..T9', () => {
    expect(touchPadsFor('esp32-s3').map((t) => t.pad)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
    expect(touchPadsFor('esp32').find((t) => t.pad === 8)?.gpio).toBe(33);
  });
  it('is offered for esp32 and s3 boards, not c3 or AVR', () => {
    expect(supportsInputInjection('esp32-s3' as never)).toBe(true);
    expect(supportsInputInjection('esp32-s3-cam' as never)).toBe(true);
    expect(supportsInputInjection('esp32' as never)).toBe(true);
    expect(supportsInputInjection('esp32-c3' as never)).toBe(false);
  });
  it('bridge sends esp32_touch_set; release sends the chip idle value', () => {
    const sent: unknown[] = [];
    const mk = (kind: string) => {
      const b = Object.create(Esp32Bridge.prototype) as { boardKind: string; _send: (p: unknown) => void };
      b.boardKind = kind;
      b._send = (p) => sent.push(p);
      return b as unknown as Esp32Bridge;
    };
    mk('esp32-s3').setTouch(5, 40000);
    mk('esp32-s3').releaseTouch(5);
    mk('esp32').releaseTouch(3);
    expect(sent).toEqual([
      { type: 'esp32_touch_set', data: { pad: 5, raw: 40000 } },
      { type: 'esp32_touch_set', data: { pad: 5, raw: 0xffffffff } },
      { type: 'esp32_touch_set', data: { pad: 3, raw: 0 } },
    ]);
  });
});
