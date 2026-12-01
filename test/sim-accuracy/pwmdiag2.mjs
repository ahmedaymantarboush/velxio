import { openApp, sleep, run } from './simlib.mjs';
const { browser, page } = await openApp({ project: '/downloads/project-s3motor.vlx', flash: '/downloads/ledc_motor.flash-071ee461.bin' });
await run(page);
for (let i = 0; i < 30; i++) { await sleep(700); const s = await page.evaluate(() => (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /^STEP /.test(l)).pop() || ''); if (/75%/.test(s)) break; }
const dump = await page.evaluate(() => {
  const es = window.__velxioStores.useElectricalStore?.getState?.();
  const sim = window.__velxioStores.getBoardSimulator('esp32-s3-1');
  const pm = sim?.pinManager;
  let pminfo = null;
  try {
    pminfo = pm && pm.pins ? Object.keys(pm.pins).filter(k => /^(5|GPIO5|io5)$/i.test(String(k))).map(k => [k, JSON.stringify(pm.pins[k]).slice(0, 200)]) : Object.keys(pm || {}).slice(0, 20);
  } catch (e) { pminfo = 'err ' + String(e).slice(0, 80); }
  const step = (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /^STEP /.test(l)).pop();
  const nv = es?.nodeVoltages ? Object.fromEntries(Object.entries(es.nodeVoltages).slice(0, 40)) : null;
  return { step, nv, keys: es ? Object.keys(es).slice(0, 40) : null, pminfo, mode: es?.analysisMode, converged: es?.converged };
});
console.log(JSON.stringify(dump).slice(0, 2500));
await browser.close();
