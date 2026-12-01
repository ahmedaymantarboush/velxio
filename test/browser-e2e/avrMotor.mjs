import puppeteer from 'puppeteer-core';
import fs from 'fs';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const hex = fs.readFileSync('/downloads/avr-rcd1027.hex', 'utf-8');
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--window-size=1600,1000'],
  defaultViewport: { width: 1600, height: 1000 } });
const page = await browser.newPage();
await page.setRequestInterception(true);
page.on('request', req => {
  const u = req.url();
  if (u.includes('/compile/start')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ job_id: 'avr1' }) });
  if (u.includes('/compile/status/')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: 'done', stdout: 'avr fixture', result: { success: true, hex_content: hex, stdout: 'avr fixture', stderr: '' } }) });
  req.continue();
});
page.on('console', m => { const t = m.text(); if (/motor|rpm|error|Error/i.test(t)) console.log('console:', t.slice(0, 200)); });
await page.goto('http://127.0.0.1:5173/editor', { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(8000);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === '\u00d7'); if (b) b.click(); });
await sleep(300);
const inputs = await page.$$('input[type=file]');
let target = null;
for (const h of inputs) { const acc = await (await h.getProperty('accept')).jsonValue(); if ((acc || '').includes('.vlx')) target = h; }
await target.uploadFile('/downloads/project-motor.vlx');
await sleep(2200);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === 'Load'); if (b) b.click(); });
await sleep(3000);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === 'Cancel'); if (b) b.click(); });
await sleep(800);
await page.screenshot({ path: '/downloads/shots/62-motor-canvas.png' });
const run = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /^Run\b/i.test((x.getAttribute('title') || '').trim())); if (b) { b.click(); return b.getAttribute('title'); } return null; });
console.log('run clicked:', run);
const read = async () => page.evaluate(() => {
  const els = [...document.querySelectorAll('*')].filter(e => e.tagName.toLowerCase().includes('rcd1027'));
  const out = els.map(e => ({ rpm: e.getAttribute('rpm'), vib: e.getAttribute('vibration'), running: e.hasAttribute('running') }));
  const txt = (document.body.innerText || '').split('\n').filter(l => /rpm|STEP|duty/i.test(l)).slice(0, 6);
  return { out, txt };
});
const series=[];
let done=false;
for (let i=0;i<40 && !done;i++){ await sleep(300); const r=await read(); const v=Number(r.out[0]?.rpm||0); series.push(v);
  if (v>=8000) { done=true;
    await page.screenshot({ path: '/downloads/shots/62-motor-running.png' });
    const el = await page.evaluate(()=>{ const e=document.querySelector('[data-component-id="rcd1027_1"]'); if(!e) return null; const r=e.getBoundingClientRect(); return {x:Math.max(0,r.left-80),y:Math.max(0,r.top-60),width:r.width+160,height:r.height+120}; });
    if (el) await page.screenshot({ path: '/downloads/shots/64-motor-readout.png', clip: el });
    await page.screenshot({ path: '/downloads/shots/65-motor-serial.png', clip: { x: 605, y: 670, width: 745, height: 175 } });
  } }
console.log('series', JSON.stringify(series));
await browser.close();
