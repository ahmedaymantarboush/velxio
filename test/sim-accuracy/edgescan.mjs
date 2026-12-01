import { openApp, sleep, run } from './simlib.mjs';
const project = process.argv[2], flash = process.argv[3], secs = Number(process.argv[4] || 9);
const { browser, page } = await openApp({ project, flash });
await page.evaluate(() => {
  const sim = window.__velxioStores.getBoardSimulator('esp32-s3-1');
  window.__e = {}; window.__t = {};
  const prev = sim.onPinChangeWithTime;
  sim.onPinChangeWithTime = (pin, st, t) => {
    const e = (window.__e[pin] ||= { n: 0, first: t, last: t, rises: 0 });
    e.n++; e.last = t; if (st) e.rises++;
    if (prev) prev(pin, st, t);
  };
});
await run(page);
await sleep(secs * 1000);
const r = await page.evaluate(() => ({
  edges: window.__e,
  step: (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => l && !/^(Code|Both|Circuit|Arduino)/.test(l)).slice(-6),
}));
console.log(JSON.stringify(r.edges));
console.log('serial tail:', JSON.stringify(r.step).slice(0, 400));
await browser.close();
