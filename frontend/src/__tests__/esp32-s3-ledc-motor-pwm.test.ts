/**
 * ESP32-S3 LEDC PWM reaches a part on the pad (RCD1027 motor on GPIO5).
 *
 * The QEMU worker reports an LEDC duty as (channel, duty) and the pad's matrix
 * routing as (gpio, signal). The S3's LEDC is one bank of 8 low-speed channels
 * on signals 73..80; the classic ESP32's are 71..86. The tab resolved
 * channel -> signal with the classic table, so S3 channel 0 looked up signal 71,
 * found no pad (GPIO5 carries 73) and the motor sat at 0 rpm while the firmware
 * printed its duty ladder. The worker now names the signal in the event.
 *
 * The events below are the ones a real esp32s3-picsimlab run of the
 * ledc_motor fixture emitted (20 kHz, 10 bit, GPIO5, LEDC channel 0).
 */
import { describe, it, expect } from 'vitest';
import {
  useSimulatorStore,
  getBoardPinManager,
  makeLedcDutyHandler,
  makeGpioRoutingHandler,
  ensureSignalRouter,
} from '../store/useSimulatorStore';
import { collectPinStates } from '../simulation/spice/collectPinStates';
import { PartSimulationRegistry } from '../simulation/parts/PartSimulationRegistry';
import { RCD1027_METADATA_ID, rcd1027SteadySpeed } from '../simulation/spice/models/rcd1027Motor';
import '../simulation/parts/Rcd1027MotorPart';
import type { BoardKind } from '../types/board';

const WIRES = [{ start: { componentId: 's3', pinName: '5' }, end: { componentId: 'motor', pinName: '+' } }];

function element(): HTMLElement {
  const attrs = new Map<string, string>();
  return {
    setAttribute: (k: string, v: string) => attrs.set(k, v),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    hasAttribute: (k: string) => attrs.has(k),
    removeAttribute: (k: string) => attrs.delete(k),
  } as unknown as HTMLElement;
}

function motorRpm(boardId: string, pin: number): number {
  const pm = getBoardPinManager(boardId)!;
  const el = element();
  const stop = PartSimulationRegistry.get(RCD1027_METADATA_ID)!.attachEvents!(
    el,
    { pinManager: pm } as never,
    (name: string) => (name === '+' ? pin : null),
    'motor',
    () => null,
  );
  const rpm = Number(el.getAttribute('rpm'));
  (stop as unknown as () => void)?.();
  return rpm;
}

describe('ESP32-S3 LEDC -> pad PWM', () => {
  it('a duty on S3 channel 0 drives GPIO5 (signal 73) and spins the motor', () => {
    useSimulatorStore.getState().addBoard('esp32-s3' as BoardKind, 0, 0, 's3');
    const pm = getBoardPinManager('s3')!;
    ensureSignalRouter('s3');
    makeGpioRoutingHandler('s3')({ gpio: 5, signal_id: 73 });
    const onDuty = makeLedcDutyHandler('s3');

    // What the worker sends for channel 0 on the S3: the signal and the carrier.
    onDuty({ channel: 0, duty_pct: 50.05, signal_id: 73, freq_hz: 20000 });
    expect(pm.getPwmValue(5)).toBeCloseTo(0.5005, 4);
    expect(pm.getPwmFreq(5)).toBe(20000);
    expect(collectPinStates('s3', 's3' as unknown as BoardKind, WIRES)['5']).toEqual({
      type: 'pwm',
      duty: expect.closeTo(0.5005, 4),
    });
    // the motor, read from the pad: the duty-weighted steady speed at the 3.3 V pad
    expect(motorRpm('s3', 5)).toBeGreaterThan(30);

    onDuty({ channel: 0, duty_pct: 100, signal_id: 73, freq_hz: 20000 });
    const full = motorRpm('s3', 5);
    onDuty({ channel: 0, duty_pct: 25.02, signal_id: 73, freq_hz: 20000 });
    const quarter = motorRpm('s3', 5);
    expect(full).toBeGreaterThan(quarter);
    expect(rcd1027SteadySpeed(3.3)).toBeGreaterThan(0);

    onDuty({ channel: 0, duty_pct: 0, signal_id: 73, freq_hz: 20000 });
    expect(pm.getPwmValue(5)).toBe(0);
    expect(motorRpm('s3', 5)).toBeLessThan(30);
  });

  it('an S3 duty-table slot with no channel (signal_id -1) moves no pad', () => {
    useSimulatorStore.getState().addBoard('esp32-s3' as BoardKind, 0, 0, 's3c');
    const pm = getBoardPinManager('s3c')!;
    ensureSignalRouter('s3c');
    makeGpioRoutingHandler('s3c')({ gpio: 5, signal_id: 79 });
    makeLedcDutyHandler('s3c')({ channel: 8, duty_pct: 100, signal_id: -1 });
    expect(pm.getPwmValue(5)).toBe(0);
  });

  it('without signal_id the classic table is used and S3 channel 0 finds nothing (the bug)', () => {
    useSimulatorStore.getState().addBoard('esp32-s3' as BoardKind, 0, 0, 's3b');
    const pm = getBoardPinManager('s3b')!;
    ensureSignalRouter('s3b');
    makeGpioRoutingHandler('s3b')({ gpio: 5, signal_id: 73 });
    makeLedcDutyHandler('s3b')({ channel: 0, duty_pct: 50 });
    expect(pm.getPwmValue(5)).toBe(0);
  });

  it('classic ESP32 events keep working through the channel table', () => {
    useSimulatorStore.getState().addBoard('esp32' as BoardKind, 0, 0, 'classic');
    const pm = getBoardPinManager('classic')!;
    ensureSignalRouter('classic');
    makeGpioRoutingHandler('classic')({ gpio: 13, signal_id: 71 });
    makeLedcDutyHandler('classic')({ channel: 0, duty_pct: 10, freq_hz: 50 });
    expect(pm.getPwmValue(13)).toBeCloseTo(0.1, 4);
    makeLedcDutyHandler('classic')({ channel: 0, duty_pct: 20, signal_id: 71, freq_hz: 50 });
    expect(pm.getPwmValue(13)).toBeCloseTo(0.2, 4);
  });
});
