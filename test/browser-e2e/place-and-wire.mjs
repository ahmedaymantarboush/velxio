import puppeteer from 'puppeteer-core';
import fs from 'fs';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const FIX = process.env.FIXTURE || '/home/sandbox/work/velxio/esp32s3-i2s-fixtures/out/sh1106.flash.bin';
const b64 = fs.readFileSync(FIX).toString('base64');
console.log('fixture', FIX, 'b64 len', b64.length);
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--window-size=1600,1000','--autoplay-policy=no-user-gesture-required'],
  defaultViewport: { width: 1600, height: 1000 } });
const page = await browser.newPage();
page.on('pageerror', e => console.log('[pageerror]', e.message));
await page.setRequestInterception(true);
page.on('request', req => {
  const u = req.url();
  if (u.includes('/compile/start')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ job_id: 'stub1' }) });
  if (u.includes('/compile/status/')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: 'done', stdout: '', result: { success: true, binary_content: b64, stdout: '', stderr: '' } }) });
  req.continue();
});
await page.goto('http://127.0.0.1:5173/editor', { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(9000);
const clickBtn = (t) => page.evaluate((t) => {
  const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim().startsWith(t));
  if (b) { b.click(); return true; } return false;
}, t);
await clickBtn('×'); await sleep(400);
await clickBtn('Add'); await sleep(1000); await clickBtn('ESP32-S3 DevKit'); await sleep(2000);
for (const p of ['SH1106','PN532','NTAG215','INMP441','MAX98357','OV2640','RCD1027']) {
  await clickBtn('Add'); await sleep(600);
  await page.evaluate(async (p) => {
    const inp = [...document.querySelectorAll('input')].find(i => i.placeholder === 'Search components...');
    if (!inp) return;
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(inp, p);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 600));
    const b = [...document.querySelectorAll('button')].find(x => new RegExp('^' + p, 'i').test((x.innerText || '').trim()));
    if (b) b.click();
  }, p);
  await sleep(1100);
}
const layout = [['VELXIO-ESP32',430,250],['VELXIO-SH1106-I2C',920,110],['VELXIO-PN532',900,330],['VELXIO-NTAG215',1130,330],['VELXIO-INMP441',880,560],['VELXIO-MAX98357A',1120,560],['VELXIO-OV2640',640,600],['VELXIO-RCD1027',1320,660]];
for (const [tag, tx, ty] of layout) {
  const box = await page.evaluate((tag) => { const h = document.querySelector(tag); if (!h) return null; const r = h.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, tag);
  if (!box) { console.log('missing', tag); continue; }
  await page.mouse.move(box.x, box.y); await page.mouse.down(); await page.mouse.move(tx, ty, { steps: 10 }); await page.mouse.up(); await sleep(250);
}
await page.screenshot({ path: '/downloads/shots/04-spread.png' });
const pinBox = (tag, name) => page.evaluate((tag, name) => {
  const host = document.querySelector(tag);
  if (!host || !host.pinInfo) return { err: 'no-host' };
  const pins = host.pinInfo, idx = pins.findIndex(p => p.name === name);
  if (idx < 0) return { err: 'no-pin' };
  let el = host.parentElement, n = 0;
  while (el && n < 8) {
    const c = [...el.children].filter(x => x.hasAttribute && x.hasAttribute('data-pin-overlay'));
    if (c.length === pins.length) { const r = c[idx].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }
    el = el.parentElement; n++;
  }
  return { err: 'no-overlay', total: document.querySelectorAll('[data-pin-overlay]').length };
}, tag, name);
const W = [
 ['VELXIO-SH1106-I2C','SDA','VELXIO-ESP32','8'],['VELXIO-SH1106-I2C','SCL','VELXIO-ESP32','9'],['VELXIO-SH1106-I2C','VCC','VELXIO-ESP32','3V3.1'],['VELXIO-SH1106-I2C','GND','VELXIO-ESP32','GND.1'],
 ['VELXIO-PN532','SDA','VELXIO-ESP32','8'],['VELXIO-PN532','SCL','VELXIO-ESP32','9'],['VELXIO-PN532','VCC','VELXIO-ESP32','3V3.2'],['VELXIO-PN532','GND','VELXIO-ESP32','GND.2'],
 ['VELXIO-INMP441','SCK','VELXIO-ESP32','15'],['VELXIO-INMP441','WS','VELXIO-ESP32','16'],['VELXIO-INMP441','SD','VELXIO-ESP32','17'],['VELXIO-INMP441','VDD','VELXIO-ESP32','3V3.1'],['VELXIO-INMP441','GND','VELXIO-ESP32','GND.3'],['VELXIO-INMP441','L/R','VELXIO-ESP32','GND.4'],
 ['VELXIO-MAX98357A','BCLK','VELXIO-ESP32','5'],['VELXIO-MAX98357A','LRC','VELXIO-ESP32','6'],['VELXIO-MAX98357A','DIN','VELXIO-ESP32','7'],['VELXIO-MAX98357A','VIN','VELXIO-ESP32','5V'],['VELXIO-MAX98357A','GND','VELXIO-ESP32','GND.1'],
 ['VELXIO-OV2640','XCLK','VELXIO-ESP32','15'],['VELXIO-OV2640','SIOC','VELXIO-ESP32','5'],['VELXIO-OV2640','SIOD','VELXIO-ESP32','4'],['VELXIO-OV2640','VSYNC','VELXIO-ESP32','6'],['VELXIO-OV2640','HREF','VELXIO-ESP32','7'],['VELXIO-OV2640','PCLK','VELXIO-ESP32','13'],
 ['VELXIO-OV2640','D0','VELXIO-ESP32','11'],['VELXIO-OV2640','D1','VELXIO-ESP32','9'],['VELXIO-OV2640','D2','VELXIO-ESP32','8'],['VELXIO-OV2640','D3','VELXIO-ESP32','10'],['VELXIO-OV2640','D4','VELXIO-ESP32','12'],['VELXIO-OV2640','D5','VELXIO-ESP32','18'],['VELXIO-OV2640','D6','VELXIO-ESP32','17'],['VELXIO-OV2640','D7','VELXIO-ESP32','16'],
 ['VELXIO-OV2640','3V3','VELXIO-ESP32','3V3.2'],['VELXIO-OV2640','GND','VELXIO-ESP32','GND.2'],
 ['VELXIO-RCD1027','+','VELXIO-ESP32','4'],['VELXIO-RCD1027','-','VELXIO-ESP32','GND.3']
];
let ok = 0; const fails = [];
const hover = async (tag) => {
  const b = await page.evaluate((tag) => { const h = document.querySelector(tag); if (!h) return null; const r = h.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, tag);
  if (b) { await page.mouse.move(b.x, b.y); await sleep(250); }
};
for (const [t1, p1, t2, p2] of W) {
  await hover(t1); const a = await pinBox(t1, p1);
  if (a.err) { fails.push(`${t1}.${p1}:${a.err}`); continue; }
  await page.mouse.click(a.x, a.y); await sleep(200);
  await hover(t2); const b = await pinBox(t2, p2);
  if (b.err) { fails.push(`${t2}.${p2}:${b.err}`); continue; }
  await page.mouse.click(b.x, b.y); await sleep(250); ok++;
}
console.log('wires ok', ok, 'fails', fails.length, JSON.stringify(fails.slice(0, 6)));
await page.mouse.move(700, 450);
await page.screenshot({ path: '/downloads/shots/05-wired.png' });
const play = await page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].find(x => /run|start|play/i.test((x.getAttribute('aria-label') || '') + (x.getAttribute('title') || '')));
  if (b) { b.click(); return (b.getAttribute('aria-label') || b.getAttribute('title')); } return null;
});
console.log('play button:', play);
await sleep(30000);
await page.screenshot({ path: '/downloads/shots/07-run.png' });
const tail = await page.evaluate(() => (document.body.innerText || '').slice(-1200));
console.log('--- page text tail ---');
console.log(tail);
await browser.close();
