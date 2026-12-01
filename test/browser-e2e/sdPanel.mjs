import puppeteer from 'puppeteer-core';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--window-size=1600,1000','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'],
  defaultViewport: { width: 1600, height: 1000 } });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5173/editor', { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(8000);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === '\u00d7'); if (b) b.click(); });
await sleep(300);
const inputs = await page.$$('input[type=file]');
let target = null;
for (const h of inputs) { const acc = await (await h.getProperty('accept')).jsonValue(); if ((acc || '').includes('.vlx')) target = h; }
await target.uploadFile('/downloads/project-s3cam.vlx');
await sleep(2200);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === 'Load'); if (b) b.click(); });
await sleep(3000);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === 'Cancel'); if (b) b.click(); });
await sleep(800);
const box = await page.evaluate(() => {
  const el = document.querySelector('.canvas-world [data-board-id]');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
console.log('board at', JSON.stringify(box));
if (box) {
  await page.mouse.click(box.x, box.y, { button: 'right' });
  await sleep(1500);
  await page.screenshot({ path: '/downloads/shots/57-sd-panel.png' });
  const clicked = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === 'Insert card');
    if (b) { b.click(); return true; } return false;
  });
  console.log('insert clicked:', clicked);
  await sleep(1200);
  await page.screenshot({ path: '/downloads/shots/58-sd-inserted.png' });
  const labels = await page.evaluate(() => (document.body.innerText || '').split('\n').filter(l => /microSD|Insert card|Eject card|Capacity|No card/.test(l)).slice(0, 8));
  console.log('labels:', labels.join(' | '));
}
await browser.close();
