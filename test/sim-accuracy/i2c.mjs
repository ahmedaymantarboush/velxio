import fs from 'fs';
import { openApp, sleep, run, shot, check } from './simlib.mjs';
const rows = [];
const FX = '../../esp32s3-i2s-fixtures/out';
async function probe(project, tag) {
  const { browser, page } = await openApp({ project, flash: FX + '/i2c_master_probe_port0.flash.bin' });
  await run(page);
  let lines = [];
  for (let i = 0; i < 40; i++) { await sleep(1000);
    lines = await page.evaluate(() => (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /^I2CF_/.test(l)));
    if (lines.filter(l => l.startsWith('I2CF_PROBE')).length >= 4 && lines.some(l => l.startsWith('I2CF_SH1106'))) break; }
  await sleep(1500);
  await shot(page, tag);
  await browser.close();
  const ack = {}; for (const l of lines) { const m = l.match(/I2CF_PROBE addr=(0x[0-9a-f]+) ack=(\d)/); if (m) ack[m[1]] = Number(m[2]); }
  console.log(tag, JSON.stringify(ack), lines.filter(l => !l.startsWith('I2CF_PROBE')).slice(0, 6).join(' | '));
  return ack;
}
let a = await probe('projects/s3-parts.vlx', 'T6-i2c-with-oled');
rows.push(check('I2C probe 0x3C (SH1106 wired): ACK expected = 1', 1, a['0x3c'], 0, ''));
rows.push(check('I2C probe 0x24 (PN532 wired): ACK expected = 1', 1, a['0x24'], 0, ''));
rows.push(check('I2C probe 0x30 (no device on this bus; OV2640 is on SDA4/SCL5): NACK expected = 0', 0, a['0x30'], 0, ''));
rows.push(check('I2C probe 0x50 (wrong address, nothing there): NACK expected = 0', 0, a['0x50'], 0, ''));
a = await probe('projects/s3-no-oled.vlx', 'T6-i2c-no-oled');
rows.push(check('I2C probe 0x3C with SH1106 removed from the canvas: NACK expected = 0', 0, a['0x3c'], 0, ''));
rows.push(check('I2C probe 0x24 still ACKs with SH1106 removed = 1', 1, a['0x24'], 0, ''));
fs.writeFileSync('results-i2c.json', JSON.stringify(rows, null, 1));
