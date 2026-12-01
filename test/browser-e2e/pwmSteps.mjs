import puppeteer from 'puppeteer-core';
import fs from 'fs';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const FIX = process.env.FIXTURE || '/downloads/ledc_motor.flash-071ee461.bin';
const PROJECT = process.env.PROJECT || '/downloads/project-s3motor.vlx';
const b64 = fs.readFileSync(FIX).toString('base64');
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--window-size=1600,1000'],
  defaultViewport: { width: 1600, height: 1000 } });
const page = await browser.newPage();
await page.setRequestInterception(true);
page.on('request', req => {
  const u = req.url();
  if (u.includes('/compile/start')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ job_id: 'pwm' }) });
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

const read = () => page.evaluate(() => {
  const el = [...document.querySelectorAll('*')].find(e => e.tagName.toLowerCase().includes('rcd1027'));
  const rpm = el ? el.getAttribute('rpm') : null;
  const vib = el ? el.getAttribute('vibration') : null;
  const lines = (document.body.innerText || '').split('\n').map(l => l.trim());
  const steps = lines.filter(l => /^STEP \d+ duty=/.test(l));
  const last = steps[steps.length - 1] || '';
  const m = last.match(/duty=(\d+)\/1023 \((\d+)%\)/);
  return { rpm: Number(rpm || 0), vib, pct: m ? Number(m[2]) : null, duty: m ? Number(m[1]) : null, last, start: lines.find(l => l.includes('LEDC_MOTOR_START')) || '' };
});

const best = new Map();
const shots = new Map();
const samples = [];
let startLine = '';
for (let i = 0; i < 260; i++) {
  await sleep(250);
  const r = await read();
  if (r.start && !startLine) { startLine = r.start; console.log('start:', r.start); }
  if (r.pct === null) continue;
  samples.push(`${r.pct}%->${r.rpm}`);
  if (!best.has(r.pct)) best.set(r.pct, 0);
  if (r.rpm > best.get(r.pct)) best.set(r.pct, r.rpm);
  if (!shots.has(r.pct)) shots.set(r.pct, 0);
  shots.set(r.pct, shots.get(r.pct) + 1);
  if (shots.get(r.pct) === 4 && r.pct > 0) {
    await page.screenshot({ path: `/downloads/shots/94-pwm-${r.pct}.png` });
  }
  if (best.size >= 5 && [...shots.values()].every(v => v >= 4)) break;
}
console.log('per-duty max rpm:', JSON.stringify([...best.entries()].sort((a, b) => a[0] - b[0])));
console.log('tail:', samples.slice(-10).join(' | '));
const el = await page.evaluate(() => { const e = [...document.querySelectorAll('*')].find(x => x.tagName.toLowerCase().includes('rcd1027')); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.max(0, r.left - 80), y: Math.max(0, r.top - 60), width: r.width + 160, height: r.height + 120 }; });
if (el) await page.screenshot({ path: '/downloads/shots/95-pwm-readout.png', clip: el });
await page.screenshot({ path: '/downloads/shots/93-pwm-final.png' });
await browser.close();
