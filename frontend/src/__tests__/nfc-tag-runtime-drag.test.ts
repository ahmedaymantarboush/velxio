// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import {
  RUNTIME_MOVABLE_PARTS,
  pressPassesThroughWhileRunning,
} from '../components/simulator/SimulatorCanvas';
import { PartSimulationRegistry } from '../simulation/parts/PartSimulationRegistry';
import '../simulation/nfc/Ntag215Part';

describe('NFC tag can be dragged while the simulation runs', () => {
  it('the movable id is the id the NTAG215 part registers under', () => {
    expect(PartSimulationRegistry.get('ntag215')).toBeDefined();
    expect(RUNTIME_MOVABLE_PARTS.has('ntag215')).toBe(true);
  });

  it('a press on the tag is claimed (drag), not passed through', () => {
    expect(pressPassesThroughWhileRunning('ntag215', false)).toBe(false);
  });

  it('buttons, switches and pots still get the raw press; sensors still claim it', () => {
    expect(pressPassesThroughWhileRunning('wokwi-pushbutton', false)).toBe(true);
    expect(pressPassesThroughWhileRunning('wokwi-slide-switch', false)).toBe(true);
    expect(pressPassesThroughWhileRunning('wokwi-dht22', true)).toBe(false);
  });
});
