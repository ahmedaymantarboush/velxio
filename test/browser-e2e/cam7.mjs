import puppeteer from 'puppeteer-core';
import fs from 'fs';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const b64 = fs.readFileSync('/home/sandbox/work/velxio/esp32s3-i2s-fixtures/out/cam_ov2640_i2c0.flash.bin').toString('base64');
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
await page.goto('http://127.0.0.1:5173/editor', { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(10000);
await page.evaluate(() => { const x = [...document.querySelectorAll('button')].find(y => (y.innerText || '').trim() === '\u00d7'); if (x) x.click(); });
await sleep(400);
const ins = await page.$$('input[type=file]');
let t = null; for (const h of ins) { const a = await (await h.getProperty('accept')).jsonValue(); if ((a || '').includes('.vlx')) t = h; }
await t.uploadFile('/downloads/project.vlx'); await sleep(2500);
await page.evaluate(() => { const x = [...document.querySelectorAll('button')].find(y => (y.innerText || '').trim() === 'Load'); if (x) x.click(); });
await sleep(3000);
// dismiss any modal left open
await page.keyboard.press('Escape'); await sleep(600); await page.keyboard.press('Escape'); await sleep(600);
const modal = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(y => (y.innerText || '').trim() === 'Cancel'); if (b) { b.click(); return true; } return false; });
console.log('modal dismissed:', modal);
await sleep(1200);
await page.screenshot({ path: '/downloads/shots/46-import-refit.png' });
const code = await page.evaluate(() => { const ta = document.querySelector('.view-lines'); return { monaco: !!document.querySelector('.monaco-editor'), lines: ta ? (ta.innerText || '').slice(0,160) : null }; });
console.log('code pane:', JSON.stringify(code));
const play = await page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].filter(x => /^Run\b/i.test((x.getAttribute('title') || '').trim()));
  if (b[0]) { b[0].click(); return b[0].getAttribute('title'); } return null;
});
console.log('play:', play);
await sleep(14000);
const cam = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /webcam/i.test(x.getAttribute('title') || '')); if (b) { b.click(); return b.getAttribute('title'); } return null; });
console.log('cam toggle:', cam);
await sleep(26000);
await page.screenshot({ path: '/downloads/shots/47-cam-fixed.png' });
const ser = await page.evaluate(() => {
  const all = (document.body.innerText || '');
  const hits = all.split('\n').filter(l => /CAM_|OV2640|frame/i.test(l));
  return hits.slice(-25);
});
console.log('--- cam serial ---'); console.log(ser.join('\n'));
await browser.close();
