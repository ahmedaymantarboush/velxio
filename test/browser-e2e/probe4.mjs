import puppeteer from 'puppeteer-core';
import fs from 'fs';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const b64 = fs.readFileSync('/home/sandbox/work/velxio/esp32s3-i2s-fixtures/out/pn532_ntag.flash.bin').toString('base64');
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
cdp.on('Network.webSocketFrameSent', (e) => {
  const p = e.response?.payloadData || '';
  console.log("[ws>]", p.slice(0, 160));
});
await page.goto('http://127.0.0.1:5173/editor', { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(9000);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === '\u00d7'); if (b) b.click(); });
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
const airBefore = await page.evaluate(() => { const a = window.__velxioNfcAir; return a ? { tags: a.tags, exchanges: a.exchanges, delivered: a.delivered } : null; });
console.log('air before run:', JSON.stringify(airBefore));
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /^Run\b/i.test((x.getAttribute('title') || '').trim())); if (b) b.click(); });
await sleep(16000);
const air = await page.evaluate(() => { const a = window.__velxioNfcAir; return a ? { tags: a.tags, exchanges: a.exchanges, delivered: a.delivered, answered: a.answered, fieldOn: [...a.fieldOn] } : null; });
console.log('air after run:', JSON.stringify(air));
const serial = await page.evaluate(() => (document.body.innerText || '').split('\n').filter(l => /PN532|NFC|UID/i.test(l)).slice(-12));
console.log('serial:', serial.join(' | '));
await page.screenshot({ path: '/downloads/shots/49-nfc.png' });
await browser.close();
