import puppeteer from 'puppeteer-core';
import fs from 'fs';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PROJECT = process.env.PROJECT || '/downloads/project-s3cam.vlx';
const FIX = process.env.FIXTURE || '/home/sandbox/work/velxio/esp32s3-i2s-fixtures/out/cam_ov2640.flash.bin';
const OUT = process.env.SHOT || '/downloads/shots/56-s3cam-frames.png';
const b64 = fs.readFileSync(FIX).toString('base64');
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
const serialLines = () => page.evaluate(() => (document.body.innerText || '').split('\n').filter(l => /CAM_|sccb|cam_hal/.test(l)));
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
// wait for the camera init, then switch the webcam on
let sawInit = false;
for (let i = 0; i < 20; i++) {
  await sleep(1500);
  const lines = await serialLines();
  if (lines.some(l => /CAM_INIT_OK|CAM_START/.test(l))) { sawInit = true; break; }
}
const cam = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /webcam/i.test(x.getAttribute('title') || '')); if (b) { b.click(); return b.getAttribute('title'); } return null; });
console.log('init seen:', sawInit, '| cam toggle:', cam);
// wait until real frames are in the monitor, then shoot that
let frames = [];
for (let i = 0; i < 20; i++) {
  await sleep(1500);
  const lines = await serialLines();
  frames = lines.filter(l => /CAM_FRAME n=/.test(l));
  if (frames.length >= 3) break;
}
console.log('frames:', frames.slice(-4).join(' | '));
await page.screenshot({ path: OUT });
console.log('shot:', OUT);
await browser.close();
