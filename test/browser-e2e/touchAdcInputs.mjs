// Drives the Inputs panel (ADC + touch) against the real stack with the
// touch_adc_loop ESP-IDF firmware. compile is stubbed with the merged flash image.
// FIXTURE=<flash.bin> PROJECT=<vlx> SHOT=<prefix> node touchAdcInputs.mjs   (backend :8001, vite :5173)
import puppeteer from 'puppeteer-core';
import fs from 'fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FIX = process.env.FIXTURE, PROJECT = process.env.PROJECT, SHOT = process.env.SHOT || '/downloads/shots/inputs';
const b64 = fs.readFileSync(FIX).toString('base64');
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--window-size=1600,1000'], defaultViewport: { width: 1600, height: 1000 } });
const page = await browser.newPage();
await page.setRequestInterception(true);
page.on('request', (req) => {
  const u = req.url();
  if (u.includes('/compile/start')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ job_id: 'stub1' }) });
  if (u.includes('/compile/status/')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: 'done', stdout: '', result: { success: true, binary_content: b64, stdout: '', stderr: '' } }) });
  req.continue();
});
const click = (pred) => page.evaluate(pred, 0);
const btnText = (t) => page.evaluate((t) => { const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === t); if (b) b.click(); return !!b; }, t);
const ta = () => page.evaluate(() => (document.body.innerText || '').split('\n').filter((l) => /^TA /.test(l.trim())));
const last = async () => { const l = await ta(); return l[l.length - 1] || '(none)'; };
const setInput = async (testid, value) => {
  const h = await page.$(`[data-testid="${testid}"]`);
  await h.click();
  await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
  await page.keyboard.type(String(value));
};
await page.goto('http://127.0.0.1:5173/editor', { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(8000);
await btnText('\u00d7');
let target = null;
for (const h of await page.$$('input[type=file]')) { const acc = await (await h.getProperty('accept')).jsonValue(); if ((acc || '').includes('.vlx')) target = h; }
await target.uploadFile(PROJECT);
await sleep(2200); await btnText('Load'); await sleep(3000); await btnText('Cancel'); await sleep(500);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /^Run\b/i.test((x.getAttribute('title') || '').trim())); if (b) b.click(); });
for (let i = 0; i < 40; i++) { await sleep(1500); if ((await ta()).some((l) => /adc3=/.test(l))) break; }
console.log('BASE      :', await last());
await page.screenshot({ path: SHOT + '-1-running-baseline.png' });
await page.click('[data-testid="esp32-inputs-toggle"]'); await sleep(600);
await page.screenshot({ path: SHOT + '-2-panel-adc.png' });
// ADC: GPIO3 -> 1650 mV, GPIO4 -> 3000 mV
await setInput('adc-input-3', 1650); await setInput('adc-input-4', 3000); await sleep(1800);
console.log('ADC set   :', await last());
await page.screenshot({ path: SHOT + '-3-adc-set.png' });
// sweep GPIO3
for (const mv of [0, 500, 1000, 2000, 3300]) { await setInput('adc-input-3', mv); await sleep(1500); console.log('ADC3 sweep', String(mv).padStart(4), 'mV ->', await last()); }
await setInput('adc-input-3', 1650); await sleep(1500);
// Touch tab
await page.click('[data-testid="esp32-inputs-tab-touch"]'); await sleep(400);
console.log('TOUCH idle:', await last());
await page.click('[data-testid="touch-press-5"]'); await sleep(1800);
console.log('T5 touch  :', await last());
await page.screenshot({ path: SHOT + '-4-touch-pressed.png' });
await setInput('touch-input-6', 31000); await sleep(1800);
console.log('T6 31000  :', await last());
await page.click('[data-testid="touch-release-5"]'); await sleep(1800);
console.log('T5 release:', await last());
await page.screenshot({ path: SHOT + '-5-touch-released.png' });
// Stop: the panel must forget what it injected (guest restarts from defaults)
const before = await page.$eval('[data-testid="touch-input-6"]', (e) => e.value);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /^Stop\b/i.test((x.getAttribute('title') || '').trim())); if (b) b.click(); });
await sleep(2500);
const after = await page.$eval('[data-testid="touch-input-6"]', (e) => e.value);
console.log('PANEL touch6 before stop:', JSON.stringify(before), ' after stop:', JSON.stringify(after));
await page.screenshot({ path: SHOT + '-6-after-stop.png' });
await browser.close();
