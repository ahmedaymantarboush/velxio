import fs from 'fs';
import { openApp, sleep, run, shot, check } from './simlib.mjs';
const rows = [];
const VDD = 3.3;
const { browser, page } = await openApp({ project: '/downloads/project-s3motor.vlx', flash: '/downloads/ledc_motor.flash-071ee461.bin' });
await run(page);
const readState = () => page.evaluate(() => {
  const lines = (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /LEDC_MOTOR_START|^STEP \d+ duty=/.test(l));
  const el = [...document.querySelectorAll('*')].find(x => x.tagName.toLowerCase().includes('rcd1027'));
  const es = window.__velxioStores.useElectricalStore?.getState?.();
  const nv = es?.nodeVoltages || {};
  const drive = Object.entries(nv).filter(([k]) => !/rail/i.test(k)).map(([, v]) => v);
  return {
    start: lines.find(l => /LEDC_MOTOR_START/.test(l)) || '',
    step: lines.filter(l => /^STEP /.test(l)).pop() || '',
    rpm: el ? Number(el.getAttribute('rpm') || 0) : null,
    node: drive.length ? Math.max(...drive) : null,
    conv: es?.converged,
  };
});
let st = null;
for (let i = 0; i < 40; i++) { await sleep(500); st = await readState(); if (st.step) break; }
const start = st.start;
const gpio = Number((start.match(/gpio=(\d+)/) || [, ''])[1]);
const freq = Number((start.match(/freq=(\d+)/) || [, ''])[1]);
console.log('start:', start);
const got = {};
let last = null;
for (let i = 0; i < 130; i++) {
  await sleep(350);
  const s = await readState();
  if (!s.step) continue;
  const pct = Number((s.step.match(/\((\d+)%\)/) || [, '-1'])[1]);
  if (last && last.step === s.step && !got[pct]) {
    const cmd = Number((s.step.match(/duty=(\d+)\/1023/) || [, ''])[1]) / 1023;
    got[pct] = { pct, cmd, node: s.node, rpm: s.rpm, step: s.step };
    console.log(pct + '%', JSON.stringify(got[pct]));
  }
  last = s;
  if (Object.keys(got).length >= 5) break;
}
await shot(page, 'T10-ledc-pwm');
await browser.close();
const r100 = got[100];
for (const pct of [0, 25, 50, 75, 100]) {
  const b = got[pct];
  if (!b || b.node === null) continue;
  rows.push(check(`PWM ${pct}% duty: average voltage on the motor node = ${(b.cmd * VDD).toFixed(4)} V`, b.cmd * VDD, b.node, 0.02, 'V', 0.005));
}
if (r100) for (const pct of [25, 50, 75]) {
  const b = got[pct]; if (!b) continue;
  rows.push(check(`Motor rpm at ${pct}% duty = ${pct}% of the 100% value (${r100.rpm} rpm) = ${(r100.rpm * b.cmd).toFixed(0)}`, r100.rpm * b.cmd, b.rpm, 0.02, 'rpm'));
}
const pts = [25, 50, 75, 100].map(p => got[p]).filter(Boolean);
if (pts.length === 4 && r100) {
  const xs = pts.map(p => p.cmd), ys = pts.map(p => p.rpm), n = xs.length;
  const mx = xs.reduce((a, b) => a + b) / n, my = ys.reduce((a, b) => a + b) / n;
  const sxy = xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0), sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  const slope = sxy / sxx, icpt = my - slope * mx;
  const ssr = ys.reduce((a, y, i) => a + (y - (icpt + slope * xs[i])) ** 2, 0), sst = ys.reduce((a, y) => a + (y - my) ** 2, 0);
  console.log('fit slope', slope.toFixed(1), 'rpm per unit duty; intercept', icpt.toFixed(1), 'R2', (1 - ssr / sst).toFixed(6));
  rows.push(check('rpm vs duty passes through the origin: |intercept| < 1% of the 100% rpm', 0, Math.abs(icpt), 0, 'rpm', 0.01 * r100.rpm));
  rows.push(check('rpm vs duty is linear: R^2 = 1.000', 1, 1 - ssr / sst, 0, '', 0.001));
  rows.push(check('rpm per unit duty from the fit equals the 100% rpm', r100.rpm, slope, 0.02, 'rpm/duty'));
}
fs.writeFileSync('results-pwm.json', JSON.stringify({ start, gpio, freq, got, rows }, null, 1));
