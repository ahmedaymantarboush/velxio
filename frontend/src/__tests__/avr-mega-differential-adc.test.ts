/**
 * ATmega2560 differential ADC inputs (datasheet DS40002211A section 26.7 and
 * Table 26-4). Before this the mux table had no differential rows, so every
 * differential read fell through to a constant 0 V and the sketch got 0.
 *
 * Expected codes are hand-computed from  ADC = (Vpos - Vneg) * gain * 512 / Vref,
 * two's complement, clamped to -512..511, with Vref = AVCC = 5 V.
 * They run the real peripheral: ADMUX/ADCSRB/ADCSRA are written through the
 * CPU and the clock is stepped until the conversion finishes.
 */
import { describe, it, expect } from 'vitest';
import { avrInstruction } from 'avr8js';
import { AVRSimulator, differentialAdcResult } from '../simulation/AVRSimulator';
import { PinManager } from '../simulation/PinManager';

const ADCL = 0x78, ADCH = 0x79, ADCSRA = 0x7a, ADCSRB = 0x7b, ADMUX = 0x7c;

type Cpu = { data: Uint8Array; writeData(a: number, v: number): void; tick(): void };
type Adc = { channelValues: number[] };

/** One conversion of MUX5:0 `mux` with the given channel voltages; returns the 10-bit result and ADC register bytes. */
function convert(mux: number, volts: Record<number, number>, admuxExtra = 0): { code: number; adch: number } {
  const sim = new AVRSimulator(new PinManager(), 'mega');
  sim.loadHex(':00000001FF\n');
  const cpu = (sim as unknown as { cpu: Cpu }).cpu;
  const adc = sim.getADC() as unknown as Adc;
  for (const [ch, v] of Object.entries(volts)) adc.channelValues[Number(ch)] = v;
  cpu.writeData(ADMUX, 0x40 | (mux & 0x1f) | admuxExtra); // REFS0: AVCC
  cpu.writeData(ADCSRB, mux & 0x20 ? 0x08 : 0x00); // MUX5
  cpu.writeData(ADCSRA, 0x87 | 0x40); // ADEN, /128, ADSC
  for (let i = 0; i < 20000 && cpu.data[ADCSRA] & 0x40; i++) {
    avrInstruction(sim['cpu' as never] as never);
    cpu.tick();
  }
  expect(cpu.data[ADCSRA] & 0x40, 'conversion finished').toBe(0);
  const code = cpu.data[ADCL] | ((cpu.data[ADCH] & 3) << 8);
  sim.stop();
  return { code, adch: cpu.data[ADCH] };
}
const signed = (c: number) => (c & 0x200 ? c - 1024 : c);

describe('ATmega2560 differential ADC', () => {
  it('ADC1-ADC0 at 10x: +0.05 V reads +51', () => {
    // 0.05 * 10 * 512 / 5 = 51.2
    expect(signed(convert(0x09, { 1: 2.55, 0: 2.5 }).code)).toBe(51);
  });

  it('a negative difference is two complement, not 0', () => {
    // -0.05 * 10 * 512 / 5 = -51.2 -> floor -52
    const r = convert(0x09, { 1: 2.5, 0: 2.55 });
    expect(signed(r.code)).toBe(-52);
    expect(r.adch & 2, 'ADC9 (sign) set').toBe(2);
  });

  it('ADC0-ADC1 at 1x (010000): 3 V - 1 V reads +204', () => {
    // 2 * 512 / 5 = 204.8
    expect(signed(convert(0x10, { 0: 3, 1: 1 }).code)).toBe(204);
  });

  it('ADC0-ADC0 is zero whatever the pad voltage (offset measurement)', () => {
    expect(signed(convert(0x08, { 0: 3.3 }).code)).toBe(0);
  });

  it('200x saturates at +511 and -512', () => {
    expect(signed(convert(0x0b, { 1: 2.6, 0: 2.5 }).code)).toBe(511);
    expect(signed(convert(0x0b, { 1: 2.5, 0: 2.6 }).code)).toBe(-512);
  });

  it('the upper bank works: ADC15-ADC9 at 1x (MUX5:0 = 110111)', () => {
    // 1 * 512 / 5 = 102.4
    expect(signed(convert(0x37, { 15: 2, 9: 1 }).code)).toBe(102);
  });

  it('ADC11-ADC10 at 10x (101101)', () => {
    // 0.02 * 10 * 512 / 5 = 20.48
    expect(signed(convert(0x2d, { 11: 1.52, 10: 1.5 }).code)).toBe(20);
  });

  it('a single-ended read is unchanged: ADC3 at 2.5 V reads 512', () => {
    expect(convert(0x03, { 3: 2.5 }).code).toBe(512);
  });

  it('reserved codes still read 0, not garbage', () => {
    expect(convert(0x3e, { 0: 1 }).code).toBe(0);
  });
});

describe('differentialAdcResult', () => {
  it('matches the datasheet formula at the 1x quarter points', () => {
    expect(signed(differentialAdcResult(2.5, 0, 1, 5))).toBe(256);
    expect(signed(differentialAdcResult(0, 2.5, 1, 5))).toBe(-256);
    expect(signed(differentialAdcResult(5, 0, 1, 5))).toBe(511); // +512 clamps to +511
    expect(signed(differentialAdcResult(0, 5, 1, 5))).toBe(-512);
  });
});
