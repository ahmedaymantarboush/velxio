// Upload a prebuilt firmware (no compile) to the ESP32-S3 DevKit and run it.
// FW=<.bin/.hex path> SHOT=<prefix> node uploadFirmware.mjs   (backend :8001, vite :5199)
import puppeteer from 'puppeteer-core';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FW = process.env.FW, SHOT = process.env.SHOT || '/downloads/shots/up';
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--window-size=1600,1000'], defaultViewport: { width: 1600, height: 1000 } });
const page = await browser.newPage();
page.on('request', (r) => { if (r.url().includes('/compile/start')) console.log('!! COMPILE REQUEST SENT'); });
await page.goto('http://127.0.0.1:5199/editor', { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(8000);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === '×'); if (b) b.click(); });
const btn = (t) => page.evaluate((t) => { const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === t); if (b) b.click(); return !!b; }, t);
let target = null;
for (const h of await page.$$('input[type=file]')) { const acc = await (await h.getProperty('accept')).jsonValue(); if ((acc || '').includes('.vlx')) target = h; }
await target.uploadFile('/home/sandbox/velxio/test/browser-e2e/project.vlx');
await sleep(2000); await btn('Load'); await sleep(3000); await btn('Cancel'); await sleep(500);
await page.screenshot({ path: SHOT + '-1-board.png' });
let fwIn = null;
for (const h of await page.$$('input[type=file]')) { const acc = await (await h.getProperty('accept')).jsonValue(); if ((acc || '').includes('.elf')) fwIn = h; }
await fwIn.uploadFile(FW);
await sleep(2500);
await page.screenshot({ path: SHOT + '-2-uploaded.png' });
const clicked = await page.evaluate(() => {
  const c = [...document.querySelectorAll('button')].filter((b) => /^(run|start|play)/i.test((b.getAttribute('title') || b.getAttribute('aria-label') || '').trim()) && !/project|example/i.test((b.getAttribute('title') || '') + (b.getAttribute('aria-label') || '')));
  if (c[0]) { c[0].click(); return c[0].getAttribute('title') || c[0].getAttribute('aria-label'); } return null; });
console.log('run clicked:', clicked);
await sleep(30000);
await page.screenshot({ path: SHOT + '-3-running.png' });
console.log((await page.evaluate(() => document.body.innerText)).slice(-1500));
await browser.close();
