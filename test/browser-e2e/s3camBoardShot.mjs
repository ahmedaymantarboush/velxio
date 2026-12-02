import puppeteer from 'puppeteer-core';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--window-size=1600,1000'], defaultViewport: { width: 1600, height: 1000, deviceScaleFactor: 3 } });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5173/editor', { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(8000);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === '\u00d7'); if (b) b.click(); });
const inputs = await page.$$('input[type=file]'); let t=null;
for (const h of inputs) { const acc = await (await h.getProperty('accept')).jsonValue(); if ((acc||'').includes('.vlx')) t = h; }
await t.uploadFile('/tmp/e2e/s3cam.vlx'); await sleep(2200);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText||'').trim()==='Load'); if (b) b.click(); });
await sleep(3000);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText||'').trim()==='Cancel'); if (b) b.click(); });
await sleep(800);
await page.screenshot({ path: '/downloads/shots/s3cam-board-closeup.png', clip: { x: 780, y: 120, width: 400, height: 480 } });
await browser.close();
