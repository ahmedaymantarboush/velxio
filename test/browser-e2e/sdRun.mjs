import puppeteer from 'puppeteer-core';
import fs from 'fs';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const b64 = fs.readFileSync('/home/sandbox/work/velxio/esp32s3-i2s-fixtures/out/cam_ov2640.flash.bin').toString('base64');
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--window-size=1600,1000','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'],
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
let chunkFrames = 0;
cdp.on('Network.webSocketFrameSent', (e) => { const p = e.response?.payloadData || ''; if (p.includes('esp32_sd_image_chunk')) chunkFrames++; });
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
const box = await page.evaluate(() => {
  const el = document.querySelector('.canvas-world [data-board-id]');
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
await page.mouse.click(box.x, box.y, { button: 'right' });
await sleep(1500);
// pick the biggest card the panel offers, then insert it
await page.evaluate(() => {
  const sel = document.querySelector('.sd-card-section select');
  if (sel) { sel.value = String(16 * 1024 * 1024); sel.dispatchEvent(new Event('change', { bubbles: true })); }
});
await sleep(600);
const ins = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === 'Insert card'); if (b) { b.click(); return true; } return false; });
console.log('inserted:', ins);
await sleep(800);
await page.screenshot({ path: '/downloads/shots/59-sd-16mb.png' });
await page.keyboard.press('Escape');
await sleep(800);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /^Run\b/i.test((x.getAttribute('title') || '').trim())); if (b) b.click(); });
await sleep(20000);
console.log('sd chunk frames sent:', chunkFrames);
const lines = await page.evaluate(() => (document.body.innerText || '').split('\n').filter(l => /CAM_INIT_OK|CAM_FRAME n=/.test(l)).slice(-3));
console.log('serial:', lines.join(' | '));
await page.screenshot({ path: '/downloads/shots/60-sd-run.png' });
await browser.close();
