// Screenshot run: upload a ready-made firmware from the MCU's Board Options
// (Firmware tab), then show the editor's "running ready-made firmware" pane.
// Frontend only — no backend, no QEMU: the upload path is client-side.
import puppeteer from 'puppeteer-core';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PROJECT = process.env.PROJECT || '/downloads/velxio/test/browser-e2e/project.vlx';
const FIXTURE = process.env.FIXTURE || '/downloads/velxio/esp32s3-i2s-fixtures/out/ledc_motor.app.bin';
const OUTDIR = '/downloads/shots';

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--window-size=1600,1000'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('PAGEERROR:', String(e).slice(0, 300)));

const findButton = (reSrc) =>
  page.evaluate((src) => {
    const re = new RegExp(src, 'i');
    const b = [...document.querySelectorAll('button')].find(
      (x) => x.offsetParent !== null && re.test((x.innerText || '').trim()),
    );
    if (b) { b.click(); return (b.innerText || '').trim(); }
    return null;
  }, reSrc);

const waitButton = async (reSrc, tries = 20) => {
  for (let i = 0; i < tries; i++) {
    const label = await findButton(reSrc);
    if (label !== null) return label;
    await sleep(500);
  }
  return null;
};

await page.goto('http://127.0.0.1:5173/editor', { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(9000);
// The starter dialog's close is an icon; its footer Cancel also dismisses.
console.log('close starter:', (await findButton('^×$')) ?? (await findButton('^Cancel$')));
await sleep(800);

// Import the .vlx through the toolbar file input (accept includes .vlx).
const inputs = await page.$$('input[type=file]');
let vlxInput = null;
for (const h of inputs) {
  const acc = await (await h.getProperty('accept')).jsonValue();
  if ((acc || '').includes('.vlx')) vlxInput = h;
}
if (!vlxInput) throw new Error('no .vlx file input found');
await vlxInput.uploadFile(PROJECT);
console.log('load confirm:', await waitButton('^Load$', 20));
// Wait until the board is really on the canvas.
let boardOk = false;
for (let i = 0; i < 20; i++) {
  boardOk = await page.evaluate(() => !!document.querySelector('#esp32-s3-1'));
  if (boardOk) break;
  await sleep(500);
}
console.log('board on canvas:', boardOk);

// Right-click the board to open its inspector. The board's DOM box can sit
// under the code pane (canvas transform), so dispatch the contextmenu event
// on the element itself instead of clicking by coordinates.
const rightClicked = await page.evaluate(() => {
  const el = document.querySelector('#esp32-s3-1');
  if (!el) return false;
  const r = el.getBoundingClientRect();
  el.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: r.x + r.width / 2,
      clientY: r.y + 40,
    }),
  );
  return true;
});
console.log('contextmenu dispatched:', rightClicked);
await sleep(1500);
await page.screenshot({ path: `${OUTDIR}/fw-01-inspector.png` });

const opened = await findButton('^Board Options');
console.log('board options:', opened);
await sleep(1200);
console.log('firmware tab:', await waitButton('^Firmware$', 10));
await sleep(800);
await page.screenshot({ path: `${OUTDIR}/fw-02-firmware-tab-empty.png` });

// Upload through the Firmware tab's hidden input (accept .hex,.bin,.elf,.ihex).
// The toolbar keeps its own hidden input with the same accept, so pick the
// one inside the Board Options dialog (.bom-modal).
const inputs2 = await page.$$('input[type=file]');
let fwInput = null;
for (const h of inputs2) {
  const acc = await (await h.getProperty('accept')).jsonValue();
  if (!(acc || '').includes('.elf')) continue;
  const inModal = await h.evaluate((el) => !!el.closest('.bom-modal'));
  if (inModal) { fwInput = h; break; }
  if (!fwInput) fwInput = h;
}
console.log('fw input found:', !!fwInput);
if (!fwInput) throw new Error('no firmware file input found');
await fwInput.uploadFile(FIXTURE);
await sleep(3000);
await page.screenshot({ path: `${OUTDIR}/fw-03-firmware-tab-loaded.png` });

// Close the modal (footer button on the firmware tab is "Close").
console.log('close modal:', await findButton('^Close$'));
await sleep(1500);
await page.screenshot({ path: `${OUTDIR}/fw-04-workspace-panel.png` });

const bodyText = await page.evaluate(() => (document.body.innerText || '').slice(0, 6000));
console.log('--- page text markers ---');
for (const marker of ['Running ready-made firmware', 'ledc_motor', '0x10000', 'Back to code', 'Offsets', 'Bootloader', 'Partition table']) {
  console.log(marker, '=>', bodyText.includes(marker));
}
await browser.close();
console.log('DONE');
