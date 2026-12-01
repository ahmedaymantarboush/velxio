// Static analog cases: expected values are computed by hand here, measured values come from the app's own solve.
import fs from 'fs';
import { openApp, sleep, electrical, shot, check } from './simlib.mjs';
const rows = [];
// --- T1/T2: 9 V battery -> ammeter -> 1k -> 2k2 -> back; voltmeter over 2k2
{
  const { browser, page } = await openApp({ project: 'projects/ohm-divider.vlx' });
  await sleep(4000);
  const e = await electrical(page);
  const v = (pin) => e.nodeVoltages[e.pinNetMap[pin]];
  const iAmm = Math.abs(e.branchCurrents['v_am_sense']);
  const vmid = v('r2:1') - v('r2:2');
  rows.push(check('Ohm: I = 9 V / (1k + 2k2) = 2.8125 mA', 9 / 3200, iAmm, 0.01, 'A'));
  rows.push(check('Divider: V(2k2) = 9 * 2200 / 3200 = 6.1875 V', 9 * 2200 / 3200, vmid, 0.01, 'V'));
  rows.push(check('Divider: V(1k) = 9 * 1000 / 3200 = 2.8125 V', 9 * 1000 / 3200, v('r1:1') - v('r1:2'), 0.01, 'V'));
  await shot(page, 'T1-ohm-divider');
  await browser.close();
}
// --- T3: LED + 330 ohm from 9 V. Hand solve: I = (9 - Vd)/330, Vd = n*Vt*ln(I/Is) (red: Is=1e-20, n=1.7, Vt=25.85 mV)
{
  const Vt = 0.025852, n = 1.7, Is = 1e-20, R = 330, Vs = 9;
  let I = 0.02; for (let k = 0; k < 100; k++) { const Vd = n * Vt * Math.log(I / Is + 1); I = (Vs - Vd) / (R + 1.5); }
  const Vd = n * Vt * Math.log(I / Is + 1);
  const { browser, page } = await openApp({ project: 'projects/led-resistor.vlx' });
  await sleep(4000);
  const e = await electrical(page);
  const v = (pin) => e.nodeVoltages[e.pinNetMap[pin]];
  rows.push(check(`LED+330R: I from diode eq (Vd=${Vd.toFixed(3)} V)`, I, Math.abs(e.branchCurrents['v_am_sense']), 0.02, 'A'));
  rows.push(check('LED forward voltage vs 1.8-2.2 V red LED datasheet range (midpoint 2.0 V)', 2.0, v('d1:A') - v('d1:C'), 0.1, 'V'));
  rows.push(check('LED+330R: Ohm estimate (9 - 2.0)/330 = 21.2 mA', 7 / 330, Math.abs(e.branchCurrents['v_am_sense']), 0.1, 'A'));
  await shot(page, 'T3-led-resistor');
  await browser.close();
}
fs.writeFileSync('results-analog.json', JSON.stringify(rows, null, 1));
