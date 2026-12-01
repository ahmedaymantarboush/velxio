import puppeteer from 'puppeteer-core';
import fs from 'fs';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const FIX = '/home/sandbox/work/velxio/esp32s3-i2s-fixtures/out/pn532_ntag.flash.bin';
const b64 = fs.readFileSync(FIX).toString('base64');
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--window-size=1600,1000'],
  defaultViewport: { width: 1600, height: 1000 } });
const page = await browser.newPage();
await page.setRequestInterception(true);
page.on('request', req => {
  const u = req.url();
  if (u.includes('/compile/start')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ job_id: 'stub1' }) });
  if (u.includes('/compile/status/')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: 'done', stdout: '', result: { success: true, binary_content: b64, stdout: '', stderr: '' } }) });
  req.continue();
});
const cdp = await page.createCDPSession();
await cdp.send('Network.enable');
cdp.on('Network.webSocketFrameSent', (e) => { const p = e.response?.payloadData || ''; if (/pn532|start_esp32|i2c/i.test(p)) console.log('[ws>]', p.slice(0,600)); });
await page.goto('http://127.0.0.1:5173/editor', { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(9000);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === '×'); if (b) b.click(); });
await sleep(400);
const inputs = await page.$$('input[type=file]');
let target = null;
for (const h of inputs) { const acc = await (await h.getProperty('accept')).jsonValue(); if ((acc || '').includes('.vlx')) target = h; }
await target.uploadFile('/downloads/project.vlx');
await sleep(2500);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === 'Load'); if (b) b.click(); });
await sleep(3000);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === 'Cancel'); if (b) b.click(); });
await sleep(600);
// zoom out twice to fit the whole circuit
for (let i = 0; i < 3; i++) {
  await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === '-'); if (b) b.click(); });
  await sleep(300);
}
await page.mouse.move(900, 500);
await page.screenshot({ path: '/downloads/shots/21-canvas.png' });
const titles = await page.evaluate(() => [...document.querySelectorAll('button')].map(b => ({ t: (b.innerText || '').trim().slice(0, 14), title: b.getAttribute('title') || '', aria: b.getAttribute('aria-label') || '' })).filter(o => o.title || o.aria));
console.log('BUTTONS', JSON.stringify(titles));
const clicked = await page.evaluate(() => {
  const cands = [...document.querySelectorAll('button')].filter(b => /^(run|start|play)/i.test((b.getAttribute('title') || '').trim()) || /^(run|start|play)/i.test((b.getAttribute('aria-label') || '').trim()));
  const good = cands.find(b => !/project|example/i.test((b.getAttribute('title') || '') + (b.getAttribute('aria-label') || '')));
  if (good) { good.click(); return (good.getAttribute('title') || good.getAttribute('aria-label')); }
  return null;
});
console.log('clicked', clicked);
await sleep(34000);
await page.mouse.move(900, 700);
await page.screenshot({ path: '/downloads/shots/22-pn532.png' });
const tail = await page.evaluate(() => (document.body.innerText || '').slice(-800));
console.log('--- tail ---');
console.log(tail);
await browser.close();
