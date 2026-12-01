import puppeteer from 'puppeteer-core';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--window-size=1600,1000'],
  defaultViewport: { width: 1600, height: 1000 } });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5173/editor', { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(8000);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === '\u00d7'); if (b) b.click(); });
await sleep(300);
const inputs = await page.$$('input[type=file]');
let target = null;
for (const h of inputs) { const acc = await (await h.getProperty('accept')).jsonValue(); if ((acc || '').includes('.vlx')) target = h; }
await target.uploadFile('/downloads/project-s3cam.vlx');
await sleep(2200);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === 'Load'); if (b) b.click(); });
await sleep(3000);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === 'Cancel'); if (b) b.click(); });
await sleep(800);
const box = await page.evaluate(() => { const r = document.querySelector('.canvas-world [data-board-id]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
await page.mouse.click(box.x, box.y, { button: 'right' });
await sleep(1500);
const labels = await page.evaluate(() => (document.body.innerText || '').split('\n').filter(l => /No card inserted|Run the simulation|Insert card|Card contents/.test(l)).slice(0, 5));
console.log('empty slot labels:', labels.join(' | '));
await page.screenshot({ path: '/downloads/shots/61-sd-ejected.png' });
await browser.close();
