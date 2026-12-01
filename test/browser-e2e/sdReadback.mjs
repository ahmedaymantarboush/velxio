import puppeteer from 'puppeteer-core';
import fs from 'fs';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PROJECT = process.env.PROJECT || '/downloads/project-s3cam-card.vlx';
const FIX = process.env.FIXTURE || '/downloads/sdmmc_fat_s3.flash.bin';
const OUT = process.env.SHOT || '/downloads/shots/90-sd-readback.png';
const b64 = fs.readFileSync(FIX).toString('base64');
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--window-size=1600,1000','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'],
  defaultViewport: { width: 1600, height: 1000 } });
const page = await browser.newPage();
await page.setRequestInterception(true);
page.on('request', req => {
  const u = req.url();
  if (u.includes('/compile/start')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ job_id: 'sdfat' }) });
  if (u.includes('/compile/status/')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: 'done', stdout: '', result: { success: true, binary_content: b64, stdout: '', stderr: '' } }) });
  req.continue();
});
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
await sleep(600);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /^Run\b/i.test((x.getAttribute('title') || '').trim())); if (b) b.click(); });
let lines = [];
for (let i = 0; i < 30; i++) {
  await sleep(1500);
  lines = await page.evaluate(() => (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /SDF_|SD_|sdmmc/.test(l)));
  if (lines.some(l => /SDF_RW_OK|SDF_RW_MISMATCH/.test(l))) break;
}
console.log('serial:', lines.slice(-4).join(' | '));
await sleep(9000);
const box = await page.evaluate(() => {
  const el = document.querySelector('[data-board-id]');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left + 30, y: r.top + r.height - 60, w: r.width, h: r.height, id: el.getAttribute('data-board-id') };
});
console.log('board box:', JSON.stringify(box));
if (box) {
  await page.mouse.click(box.x, box.y, { button: 'right' });
  await sleep(1200);
  const has = await page.evaluate(() => !!document.querySelector('.sd-card-section'));
  console.log('panel open:', has);
  const labels = await page.evaluate(() => { const p = document.querySelector('.sd-card-section'); return p ? (p.innerText || '').split('\n').map(l => l.trim()).filter(Boolean).slice(0, 25) : ['no panel']; });
  console.log('panel:', labels.join(' | '));
  await page.screenshot({ path: OUT });
  console.log('shot:', OUT);
}
await browser.close();
