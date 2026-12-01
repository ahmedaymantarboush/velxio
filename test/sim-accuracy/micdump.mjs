import fs from 'fs';
import { openApp, sleep, run } from './simlib.mjs';
const FX = '../../esp32s3-i2s-fixtures/out';
const { browser, page } = await openApp({ project: 'projects/s3-mic-94.vlx', flash: FX + '/rx_mic.flash.bin' });
await run(page);
const grab = () => page.evaluate(() => (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /^I2S_RX blk=/.test(l)));
let lines = [];
for (let i = 0; i < 40; i++) { await sleep(500); lines = await grab(); if (lines.length > 200) break; }
await sleep(2000);
const all = new Set();
for (let k = 0; k < 6; k++) { for (const l of await grab()) all.add(l); await sleep(600); }
const arr = [...all];
fs.writeFileSync('/tmp/mic-lines.txt', arr.join('\n') + '\n');
console.log('unique lines', arr.length);
console.log(arr.slice(0, 3).join('\n'));
await page.screenshot({ path: '/downloads/shots/acc/T7-inmp441-94.png' });
await browser.close();
