import puppeteer from 'puppeteer-core';
import fs from 'fs';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PROJECT = process.env.PROJECT || '/downloads/project-s3cam.vlx';
const FIX = '/home/sandbox/work/velxio/esp32s3-i2s-fixtures/out/cam_ov2640.flash.bin';
const b64 = fs.readFileSync(FIX).toString('base64');
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--window-size=1600,1000'],
  defaultViewport: { width: 1600, height: 1000 } });
const page = await browser.newPage();
page.on('console', m => { const t = m.text(); if (/error|fail|warn|esp32|start|worker/i.test(t)) console.log('[console]', m.type(), t.slice(0, 220)); });
page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 220)));
await page.setRequestInterception(true);
page.on('request', req => {
  const u = req.url();
  if (u.includes('/compile/start')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ job_id: 'stub1' }) });
  if (u.includes('/compile/status/')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: 'done', stdout: '', result: { success: true, binary_content: b64, stdout: '', stderr: '' } }) });
  req.continue();
});
page.on("response", r => { if (r.status() >= 400) console.log("[http]", r.status(), r.url().slice(0, 200)); });
const cdp = await page.createCDPSession();
await cdp.send('Network.enable');
cdp.on('Network.webSocketFrameSent', (e) => { const p = e.response?.payloadData || ''; const t = p.slice(0, 90); if (/start|error|firmware/i.test(t)) console.log('[ws>]', t); });
cdp.on('Network.webSocketCreated', (e) => console.log('[ws-new]', e.url.slice(-60)));
cdp.on('Network.webSocketClosed', (e) => console.log('[ws-close]', String(e.requestId).slice(0, 8)));
cdp.on('Network.webSocketFrameSent', (e) => { const p = e.response?.payloadData || ''; console.log('[ws-sent]', e.response?.opcode, p.length); });

cdp.on('Network.webSocketFrameReceived', (e) => { const p = e.response?.payloadData || ''; const t = p.slice(0, 200); if (/error|fail|start|ready|status|log/i.test(t)) console.log('[ws<]', t); });
await page.goto('http://127.0.0.1:5173/editor', { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(8000);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === '\u00d7'); if (b) b.click(); });
await sleep(300);
const inputs = await page.$$('input[type=file]');
let target = null;
for (const h of inputs) { const acc = await (await h.getProperty('accept')).jsonValue(); if ((acc || '').includes('.vlx')) target = h; }
await target.uploadFile(PROJECT);
await sleep(2200);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === 'Load'); if (b) b.click(); });
await sleep(3000);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === 'Cancel'); if (b) b.click(); });
await sleep(500);
console.log('--- click run ---');
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /^Run\b/i.test((x.getAttribute('title') || '').trim())); if (b) b.click(); });
await sleep(25000);
const st = await page.evaluate(() => (document.body.innerText || '').split('\n').slice(-14));
console.log('tail:', st.join(' | ').slice(0, 400));
await browser.close();
