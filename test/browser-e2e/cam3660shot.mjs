import puppeteer from 'puppeteer-core';
import fs from 'fs';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PROJECT = process.env.PROJECT || '/downloads/project-s3cam.vlx';
const FIX = process.env.FIXTURE || '/home/sandbox/work/velxio/esp32s3-i2s-fixtures/cam_ov3660/out/cam_ov3660.flash.bin';
const OUT = process.env.SHOT || '/downloads/shots/80-ov3660.png';
const b64 = fs.readFileSync(FIX).toString('base64');
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--window-size=1600,1000','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'],
  defaultViewport: { width: 1600, height: 1000 } });
const page = await browser.newPage();
await page.setRequestInterception(true);
page.on('request', req => {
  const u = req.url();
  if (u.includes('/compile/start')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ job_id: 'ov3660' }) });
  if (u.includes('/compile/status/')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: 'done', stdout: '', result: { success: true, binary_content: b64, stdout: '', stderr: '' } }) });
  req.continue();
});
const serialLines = () => page.evaluate(() => (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /CAM_FRAME n=|CAM_INIT_OK|CAMDBG/.test(l)));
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
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /^Run\b/i.test((x.getAttribute('title') || '').trim())); if (b) b.click(); });
let frames = [];
for (let i = 0; i < 24; i++) {
  await sleep(1500);
  frames = (await serialLines()).filter(l => /CAM_FRAME n=/.test(l));
  if (frames.length >= 4) break;
}
const cam = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /webcam|camera/i.test(x.getAttribute('title') || '')); return b ? b.getAttribute('title') : null; });
console.log('cam button:', cam);
console.log('frames:', frames.slice(-3).join(' | '));
// clear the noisy driver debug so the frame lines are what the screenshot shows
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === 'Clear'); if (b) b.click(); });
await sleep(4000);
const after = await page.evaluate(() => (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /CAM_FRAME n=/.test(l)));
console.log('after clear:', after.slice(-3).join(' | '));
let caught = false;
for (let k = 0; k < 400 && !caught; k++) {
  const last = await page.evaluate(() => { const L = (document.body.innerText || '').split('\n').map(x => x.trim()).filter(Boolean); return L[L.length - 1] || ''; });
  if (last.includes('CAM_FRAME n=')) { caught = true; break; }
  await sleep(60);
}
console.log('caught CAM_FRAME as the last serial line:', caught);
await page.screenshot({ path: OUT });
await page.screenshot({ path: OUT.replace(/\.png$/, '-serial.png'), clip: { x: 605, y: 670, width: 745, height: 175 } });
console.log('shot:', OUT);
await browser.close();
