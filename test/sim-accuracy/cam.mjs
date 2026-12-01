import fs from 'fs';
import { openApp, sleep, run, shot, check } from './simlib.mjs';
const rows = [];
const { browser, page } = await openApp({ project: '/downloads/project-s3cam.vlx', flash: '../../esp32s3-i2s-fixtures/cam_ov3660/out/cam_ov3660.flash.bin' });
await run(page);
const grab = () => page.evaluate(() => (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /CAM_START|CAM_INIT|CAM_FRAME/.test(l)));
let lines = [];
for (let i = 0; i < 30; i++) { await sleep(1500); lines = await grab(); if (lines.filter(l => /CAM_FRAME n=/.test(l)).length >= 3) break; }
await sleep(2000);
lines = await grab();
const start = lines.find(l => /^CAM_START/.test(l)) || '';
const init = lines.find(l => /^CAM_INIT_OK/.test(l)) || '';
const frames = lines.filter(l => /^CAM_FRAME n=/.test(l));
console.log('start:', start);
console.log('init:', init);
console.log('frames:', frames.slice(0, 3).join(' | '));
const f = frames[0] || '';
const fm = f.match(/CAM_FRAME n=(\d+) (\d+)x(\d+) len=(\d+) first=([0-9a-f]+) crc=([0-9a-f]+)/i);
const pid = (init.match(/pid=0x([0-9a-f]+)/i) || [, ''])[1];
rows.push(check('OV3660 sensor id reads back (PID 0x3660)', 0x3660, parseInt(pid, 16), 0, ''));
rows.push(check('frames delivered by the camera driver', 1, frames.length >= 1 ? 1 : 0, 0, ''));
if (fm) {
  rows.push(check('frame width for QVGA request', 320, Number(fm[2]), 0, 'px'));
  rows.push(check('frame height for QVGA request', 240, Number(fm[3]), 0, 'px'));
  rows.push(check('JPEG SOI marker ffd8 at the start of the frame', 0xffd8, parseInt(fm[5], 16), 0, ''));
  rows.push(check('frame payload is a real JPEG, not empty', 1, Number(fm[4]) > 100 ? 1 : 0, 0, ''));
}
// clear the driver debug so the frame lines are what the screenshot shows
await page.evaluate(() => { for (const b of document.querySelectorAll('button')) { const r = b.getBoundingClientRect(); if ((b.innerText || '').trim() === 'Clear' && r.top > 600) b.click(); } });
for (let i = 0; i < 20; i++) { await sleep(1000); const f2 = await grab(); if (f2.some(l => /^CAM_FRAME n=/.test(l))) break; }
await shot(page, 'T9-ov3660-frame');
await browser.close();
fs.writeFileSync('results-cam.json', JSON.stringify(rows, null, 1));
