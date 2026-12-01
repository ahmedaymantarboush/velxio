import { openApp, sleep, run } from './simlib.mjs';
const { browser, page } = await openApp({ project: '/downloads/project-s3motor.vlx', flash: '/downloads/ledc_motor.flash-071ee461.bin' });
const ids = await page.evaluate(() => {
  const out = [];
  for (const k of Object.keys(window.__velxioStores || {})) {
    const s = window.__velxioStores[k];
    if (s && typeof s.getState === 'function') out.push(k);
  }
  let sims = null;
  try { const st = window.__velxioStores.useBoardStore?.getState?.(); sims = st ? Object.keys(st) : null; } catch {}
  return { stores: out, sims };
});
console.log('stores', JSON.stringify(ids).slice(0, 600));
const has = await page.evaluate(() => {
  const names = ['esp32-s3-1', 's3', 'esp32s3-1'];
  const res = {};
  for (const n of names) { try { const s = window.__velxioStores.getBoardSimulator(n); res[n] = s ? Object.keys(s).slice(0, 12) : null; } catch (e) { res[n] = 'err:' + String(e).slice(0, 60); } }
  return res;
});
console.log('sims', JSON.stringify(has).slice(0, 800));
await run(page);
await sleep(6000);
const info = await page.evaluate(() => {
  const lines = (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /LEDC_MOTOR_START|^STEP \d+ duty=/.test(l));
  return { lines: lines.slice(0, 6), count: lines.length };
});
console.log('serial', JSON.stringify(info));
await sleep(4000);
const info2 = await page.evaluate(() => {
  const lines = (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /^STEP \d+ duty=/.test(l));
  const el = [...document.querySelectorAll('*')].find(x => x.tagName.toLowerCase().includes('rcd1027'));
  return { last: lines.slice(-2), count: lines.length, rpm: el ? el.getAttribute('rpm') : 'no-el', tags: [...document.querySelectorAll('*')].map(e => e.tagName.toLowerCase()).filter(t => /rcd|motor/.test(t)).slice(0, 8) };
});
console.log('serial2', JSON.stringify(info2).slice(0, 600));
await browser.close();
