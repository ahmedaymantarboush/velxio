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
await sleep(4000);
const zoom = await page.evaluate(() => (document.querySelector('.zoom-level')?.innerText || ''));
console.log('zoom label:', zoom);
await page.screenshot({ path: '/downloads/shots/48-import-code-pane.png' });
await browser.close();
