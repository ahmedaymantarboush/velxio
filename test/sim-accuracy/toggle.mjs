import fs from 'fs';
import { openApp, sleep, run, shot, check } from './simlib.mjs';
const rows = [];
const { browser, page } = await openApp({ project: 'projects/toggle-uno.vlx', hex: 'projects/avr-d8-toggle.hex' });
await page.evaluate(() => {
  const sim = window.__velxioStores.getBoardSimulator('uno1');
  window.__edges = []; const prev = sim.onPinChangeWithTime;
  sim.onPinChangeWithTime = (pin, st, t) => { if (pin === 8) window.__edges.push([st ? 1 : 0, t]); if (prev) prev(pin, st, t); };
});
await run(page); await sleep(5000);
const edges = await page.evaluate(() => window.__edges);
console.log('edges', edges.length, JSON.stringify(edges.slice(0, 6)));
const rise = edges.filter(e => e[0] === 1).map(e => e[1]);
const high = [], low = [], per = [];
for (let i = 0; i + 1 < edges.length; i++) { const d = edges[i + 1][1] - edges[i][1]; (edges[i][0] ? high : low).push(d); }
for (let i = 0; i + 1 < rise.length; i++) per.push(rise[i + 1] - rise[i]);
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const hz = 16e6, cycHigh = 2 + 262143, cycLow = 2 + 262143 + 2;
rows.push(check('AVR GPIO toggle: high time = (2 LDI + 65536*4-1) cycles / 16 MHz = 16.384 ms', cycHigh / hz * 1e3, mean(high), 0.01, 'ms'));
rows.push(check('AVR GPIO toggle: period = 2*65536*4 cycles / 16 MHz = 32.768 ms', 2 * 65536 * 4 / hz * 1e3, mean(per), 0.01, 'ms'));
rows.push(check('AVR GPIO toggle: frequency = 30.518 Hz', hz / (2 * 65536 * 4), 1e3 / mean(per), 0.01, 'Hz'));
await shot(page, 'T5-avr-toggle');
fs.writeFileSync('results-toggle.json', JSON.stringify(rows, null, 1));
await browser.close();
