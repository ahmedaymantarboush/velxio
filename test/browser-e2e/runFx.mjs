// Generic: FIXTURE=<flash.bin> PROJECT=<vlx> TAG=<name> RE=<serial regex> [CAM=1] node runFx.mjs
import puppeteer from 'puppeteer-core';
import fs from 'fs';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const FIX = process.env.FIXTURE, PROJECT = process.env.PROJECT || '/downloads/project.vlx';
const TAG = process.env.TAG || 'run', RE = new RegExp(process.env.RE || 'STEP|OK');
const WAIT = Number(process.env.WAIT || 25);
const b64 = fs.readFileSync(FIX).toString('base64');
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--window-size=1600,1000','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'],
  defaultViewport: { width: 1600, height: 1000 } });
const page = await browser.newPage();
await page.setRequestInterception(true);
page.on('request', req => {
  const u = req.url();
  if (u.includes('/compile/start')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ job_id: 'fx' }) });
  if (u.includes('/compile/status/')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: 'done', stdout: '', result: { success: true, binary_content: b64, stdout: '', stderr: '' } }) });
  req.continue();
});
const click = (fn) => page.evaluate(fn);
await page.goto('http://127.0.0.1:5173/editor', { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(8000);
await click(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === '\u00d7'); if (b) b.click(); });
await sleep(300);
const inputs = await page.$$('input[type=file]');
let target = null;
for (const h of inputs) { const acc = await (await h.getProperty('accept')).jsonValue(); if ((acc || '').includes('.vlx')) target = h; }
await target.uploadFile(PROJECT);
await sleep(2200);
await click(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === 'Load'); if (b) b.click(); });
await sleep(3000);
await click(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === 'Cancel'); if (b) b.click(); });
await sleep(600);
await click(() => { const b = [...document.querySelectorAll('button')].find(x => /^Run\b/i.test((x.getAttribute('title') || '').trim())); if (b) b.click(); });
if (process.env.CAM) { await sleep(12000); const c = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /OV2640.*webcam/i.test(x.getAttribute('title') || '')); if (b) { b.click(); return b.getAttribute('title'); } return null; }); console.log('part camera clicked:', c); await sleep(2500); console.log('after click:', await page.evaluate(() => [...document.querySelectorAll('button')].map(b => b.getAttribute('title') || '').filter(t => /webcam|stream/i.test(t)).join(' ; '))); }
let hits = [];
for (let i = 0; i < WAIT * 2; i++) {
  await sleep(500);
  hits = await page.evaluate((re) => (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => new RegExp(re).test(l)), RE.source);
  if (hits.length >= 6) break;
}
const cams = await page.evaluate(() => [...document.querySelectorAll('button')].map(b => (b.getAttribute('title') || '') + '|' + (b.innerText || '').trim()).filter(t => /camera|webcam/i.test(t)));
console.log('camera controls:', JSON.stringify(cams));
console.log('serial hits:', hits.slice(-6).join(' || '));
await sleep(1500);
await page.screenshot({ path: `/downloads/shots/${TAG}.png` });
await browser.close();
