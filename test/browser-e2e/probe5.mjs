import puppeteer from 'puppeteer-core';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--window-size=1600,1000'],
  defaultViewport: { width: 1600, height: 1000 } });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5173/editor', { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(9000);
await page.evaluate(() => { const x = [...document.querySelectorAll('button')].find(y => (y.innerText || '').trim() === '\u00d7'); if (x) x.click(); });
await sleep(400);
const ins = await page.$$('input[type=file]');
let t = null; for (const h of ins) { const a = await (await h.getProperty('accept')).jsonValue(); if ((a || '').includes('.vlx')) t = h; }
await t.uploadFile('/downloads/project.vlx'); await sleep(2500);
await page.evaluate(() => { const x = [...document.querySelectorAll('button')].find(y => (y.innerText || '').trim() === 'Load'); if (x) x.click(); });
await sleep(4500);
await page.evaluate(() => { const x = [...document.querySelectorAll('button')].find(y => (y.innerText || '').trim() === 'Cancel'); if (x) x.click(); });
await sleep(800);
const res = await page.evaluate(() => {
  const wrap = document.querySelector('.canvas-world')?.parentElement;
  const wr = wrap.getBoundingClientRect();
  const els = [...document.querySelectorAll('.canvas-world [data-board-id], .canvas-world [data-component-id]')];
  const inside = els.map(e => { const r = e.getBoundingClientRect(); return { id: e.getAttribute('data-board-id') || e.getAttribute('data-component-id'), ok: r.left >= wr.left - 2 && r.right <= wr.right + 2 && r.top >= wr.top - 2 && r.bottom <= wr.bottom + 2 }; });
  return { zoom: document.querySelector('.zoom-level')?.innerText, count: els.length, outside: inside.filter(i => !i.ok).map(i => i.id) };
});
console.log('fit:', JSON.stringify(res));
await page.screenshot({ path: '/downloads/shots/50-import-fit.png' });
await browser.close();
