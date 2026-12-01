import puppeteer from 'puppeteer-core';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--window-size=1600,1000'],
  defaultViewport: { width: 1600, height: 1000 } });
const page = await browser.newPage();
page.on('console', m => { const t = m.text(); if (/editor|group|vlx|import/i.test(t)) console.log('PAGE:', t.slice(0, 200)); });
await page.goto('http://127.0.0.1:5173/editor', { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(9000);
await page.evaluate(() => { const x = [...document.querySelectorAll('button')].find(y => (y.innerText || '').trim() === '\u00d7'); if (x) x.click(); });
await sleep(400);
const ins = await page.$$('input[type=file]');
let t = null; for (const h of ins) { const a = await (await h.getProperty('accept')).jsonValue(); if ((a || '').includes('.vlx')) t = h; }
await t.uploadFile('/downloads/project.vlx'); await sleep(2500);
await page.evaluate(() => { const x = [...document.querySelectorAll('button')].find(y => (y.innerText || '').trim() === 'Load'); if (x) x.click(); });
await sleep(3500);
const probe = await page.evaluate(() => {
  const out = {};
  const m = window.monaco;
  out.hasMonaco = !!m;
  if (m && m.editor) out.models = m.editor.getModels().map(x => [x.uri.toString(), x.getValue().slice(0, 60), x.getValue().length]);
  const vl = document.querySelector('.view-lines');
  out.viewLines = vl ? (vl.innerText || '').slice(0, 100) : null;
  out.editorText = (document.querySelector('.monaco-editor')?.innerText || '').slice(0, 100);
  out.placeholder = (document.querySelector('[class*=placeholder], [class*=empty]')?.innerText || '').slice(0, 80);
  return out;
});
console.log(JSON.stringify(probe, null, 1));
await browser.close();
