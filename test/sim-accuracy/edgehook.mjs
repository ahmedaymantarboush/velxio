import { openApp, sleep, run } from './simlib.mjs';
// Does the ESP32-S3 pin-change hook deliver edges at all? Install before Run, count every pin.
const { browser, page } = await openApp({ project: '/downloads/project-s3motor.vlx', flash: '/downloads/ledc_motor.flash-071ee461.bin' });
await page.evaluate(() => {
  const sim = window.__velxioStores.getBoardSimulator('esp32-s3-1');
  window.__e = {}; window.__simId = !!sim;
  const prev = sim.onPinChangeWithTime;
  sim.onPinChangeWithTime = (pin, st, t) => { window.__e[pin] = (window.__e[pin] || 0) + 1; if (prev) prev(pin, st, t); };
});
await run(page);
await sleep(9000);
const r = await page.evaluate(() => ({ sim: window.__simId, edges: window.__e, step: (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /^STEP /.test(l)).pop() || '' }));
console.log('hook installed on sim:', r.sim, '| step:', r.step, '| edges by pin:', JSON.stringify(r.edges));
await browser.close();
