// ESP32-S3 GPIO toggle timing.
//
// Needs the gpio_toggle fixture image built from esp32s3-i2s-fixtures/gpio_toggle:
//   . $IDF_PATH/export.sh ; ./build_gpio_toggle.sh   -> out/gpio_toggle.flash.bin
// Then: . ~/work/svc.sh ; node toggleS3.mjs
//
// Expected from the firmware's own constants (main.c prints them on the serial line):
//   GPIO 4: half period 1000 us, period 2000 us, 500 Hz
//   GPIO 5: LEDC 1000 Hz, 25% duty -> 250 us high
import fs from 'fs';
import { openApp, sleep, run, shot, check } from './simlib.mjs';
const FLASH = '../../esp32s3-i2s-fixtures/out/gpio_toggle.flash.bin';
if (!fs.existsSync(FLASH)) {
  console.error(`fixture not built: ${FLASH} is missing. Build it with esp32s3-i2s-fixtures/build_gpio_toggle.sh (needs ESP-IDF).`);
  process.exit(2);
}
const rows = [];
const { browser, page } = await openApp({ project: 'projects/s3-bare.vlx', flash: FLASH });
await page.evaluate(() => {
  const sim = window.__velxioStores.getBoardSimulator('esp32-s3-1');
  window.__edges = []; window.__src = null;
  const prev = sim.onPinChangeWithTime;
  sim.onPinChangeWithTime = (pin, st, t) => {
    if (pin === 4 || pin === 5) window.__edges.push([pin, st ? 1 : 0, t]);
    if (prev) prev(pin, st, t);
  };
});
await run(page);
await sleep(12000);
const edges = await page.evaluate(() => window.__edges);
const start = await page.evaluate(() => (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /GPIO_TOGGLE_START/.test(l))[0] || '');
console.log('start line:', start);
console.log('edges captured:', edges.length);
await shot(page, 'T11-s3-gpio-toggle');
await browser.close();
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const stats = (pin) => {
  const e = edges.filter(x => x[0] === pin);
  const high = [], low = [], per = [];
  for (let i = 0; i + 1 < e.length; i++) (e[i][1] ? high : low).push(e[i + 1][2] - e[i][2]);
  const rises = e.filter(x => x[1] === 1).map(x => x[2]);
  for (let i = 0; i + 1 < rises.length; i++) per.push(rises[i + 1] - rises[i]);
  return { n: e.length, high: mean(high), low: mean(low), period: mean(per), hz: per.length ? 1000 / mean(per) : NaN };
};
const g4 = stats(4), g5 = stats(5);
console.log('gpio4', JSON.stringify(g4), 'gpio5', JSON.stringify(g5));
rows.push(check('S3 GPIO toggle: high time = 1000 us from esp_rom_delay_us', 1.0, g4.high, 0.05, 'ms'));
rows.push(check('S3 GPIO toggle: low time = 1000 us', 1.0, g4.low, 0.05, 'ms'));
rows.push(check('S3 GPIO toggle: period = 2000 us', 2.0, g4.period, 0.05, 'ms'));
rows.push(check('S3 GPIO toggle: frequency = 500 Hz', 500, g4.hz, 0.05, 'Hz'));
rows.push(check('S3 LEDC output: period = 1 ms (1000 Hz)', 1.0, g5.period, 0.05, 'ms'));
rows.push(check('S3 LEDC output: high time = 250 us at 25% duty', 0.25, g5.high, 0.05, 'ms'));
fs.writeFileSync('results-toggle-s3.json', JSON.stringify({ start, g4, g5, rows }, null, 1));
