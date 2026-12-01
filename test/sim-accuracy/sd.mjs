import fs from 'fs';
import { openApp, sleep, run, shot, check } from './simlib.mjs';
const rows = [];
const { browser, page } = await openApp({ project: '/downloads/project-s3cam-card.vlx', flash: '/downloads/sdmmc_fat_s3.flash.bin' });
await run(page);
const grab = () => page.evaluate(() => (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /SDF_|SD_|sdmmc/.test(l)));
let lines = [];
for (let i = 0; i < 40; i++) { await sleep(1500); lines = await grab(); if (lines.some(l => /SDF_RW_OK|SDF_RW_MISMATCH|SDF_OPEN_R_FAIL|SDF_MOUNT_FAIL/.test(l))) break; }
await sleep(3000);
lines = await grab();
const all = lines.join(' | ');
console.log('serial:', all.slice(0, 600));
const mount = lines.find(l => /^SDF_MOUNT_OK/.test(l)) || '';
const read = lines.find(l => /^SDF_READ/.test(l)) || '';
const rw = lines.filter(l => /^SDF_RW_(OK|MISMATCH)/.test(l)).pop() || '';
// fgets keeps the newline, so the printed line is split: SDF_READ 'hello from velxio sd 42
const payload = (read.match(/^SDF_READ '(.*)$/) || [, ''])[1];
const written = 'hello from velxio sd 42';   // 22 chars + '\n' = 23 bytes on the card
rows.push(check('SD card mounts (SDF_MOUNT_OK seen)', 1, /^SDF_MOUNT_OK/.test(mount) ? 1 : 0, 0, ''));
rows.push(check('SD read-back returns the 23 bytes written (22 chars + newline)', written.length + 1, payload.length + 1, 0, 'bytes'));
rows.push(check('SD read-back payload identical to what was written', 1, payload === written ? 1 : 0, 0, ''));
rows.push(check('SD round-trip verdict SDF_RW_OK (no mismatch)', 1, /^SDF_RW_OK/.test(rw) ? 1 : 0, 0, ''));
console.log('mount:', mount);
console.log('read:', JSON.stringify(payload), 'len', payload.length);
await shot(page, 'T8-sd-readback');
await browser.close();
fs.writeFileSync('results-sd.json', JSON.stringify(rows, null, 1));
