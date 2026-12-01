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
await run(page);
// The pad edges arrive on the bridge (sim.bridge); the board shim's own hook only carries external pins.
await page.waitForFunction(() => !!window.__velxioStores?.getBoardSimulator('esp32-s3-1')?.bridge, { timeout: 20000 });
await page.evaluate(() => {
  const br = window.__velxioStores.getBoardSimulator('esp32-s3-1').bridge;
  window.__edges = [];
  const prev = br.onPinChangeWithTime;
  br.onPinChangeWithTime = (pin, st, t) => {
    if (pin === 4 || pin === 5 || pin === 8 || pin === 9) window.__edges.push([pin, st ? 1 : 0, t, performance.now()]);
    if (prev) prev(pin, st, t);
  };
});
await sleep(10000);
const edges = await page.evaluate(() => window.__edges);
const start = await page.evaluate(() => (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /GPIO_TOGGLE_START/.test(l))[0] || '');
console.log('start line:', start);
console.log('edges captured:', edges.length);
await shot(page, 'T11-s3-gpio-toggle');
await browser.close();
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const stats = (pin, ti = 2) => {
  const e = edges.filter(x => x[0] === pin);
  const high = [], low = [], per = [];
  for (let i = 0; i + 1 < e.length; i++) (e[i][1] ? high : low).push(e[i + 1][ti] - e[i][ti]);
  const rises = e.filter(x => x[1] === 1).map(x => x[ti]);
  for (let i = 0; i + 1 < rises.length; i++) per.push(rises[i + 1] - rises[i]);
  return { n: e.length, high: mean(high), low: mean(low), period: mean(per), hz: per.length ? 1000 / mean(per) : NaN };
};
const g4 = stats(4), g5 = stats(5);
const g4wall = stats(4, 3), g5wall = stats(5, 3); // same edges, host arrival time (the old method)
console.log('wall-clock arrival for comparison: gpio4', JSON.stringify(g4wall), 'gpio5', JSON.stringify(g5wall));
console.log('gpio4', JSON.stringify(g4), 'gpio5', JSON.stringify(g5));
rows.push(check('S3 GPIO toggle: high time = 1000 us from esp_rom_delay_us', 1.0, g4.high, 0.05, 'ms'));
rows.push(check('S3 GPIO toggle: low time = 1000 us', 1.0, g4.low, 0.05, 'ms'));
rows.push(check('S3 GPIO toggle: period = 2000 us', 2.0, g4.period, 0.05, 'ms'));
rows.push(check('S3 GPIO toggle: frequency = 500 Hz', 500, g4.hz, 0.05, 'Hz'));
rows.push(check('S3 LEDC output: period = 1 ms (1000 Hz)', 1.0, g5.period, 0.05, 'ms'));
// I2C pad edges (VELXIO_I2C_EDGES=1): SDA = GPIO 8, SCL = GPIO 9, 100 kHz, address 0x3C written, no slave (NACK).
const i2c = (() => {
  const e = edges.filter(x => x[0] === 8 || x[0] === 9).sort((a, b) => a[2] - b[2]);
  let sda = 1, scl = 1, starts = 0, stops = 0; const rises = []; const bytes = []; let cur = null;
  for (const [pin, st, t] of e) {
    if (pin === 9) { if (st && !scl) { rises.push(t); if (cur) cur.push(sda); } scl = st; }
    else { if (scl && sda && !st) { starts++; cur = []; } if (scl && !sda && st) { stops++; if (cur) bytes.push(cur); cur = null; } sda = st; }
  }
  const d = []; for (let i = 0; i + 1 < rises.length; i++) { const x = rises[i + 1] - rises[i]; if (x < 0.05) d.push(x); }
  const addr = bytes.length ? bytes[0].slice(0, 8).reduce((a, b) => (a << 1) | b, 0) : NaN;
  return { n: e.length, starts, stops, sclPeriodMs: mean(d), sclKhz: d.length ? 1 / mean(d) : NaN, addrByte: addr, ackBit: bytes.length ? bytes[0][8] : NaN, bitsPerFrame: bytes.length ? bytes[0].length : NaN };
})();
console.log('i2c', JSON.stringify(i2c));
rows.push(check('S3 I2C pads: SCL frequency = 100 kHz', 100, i2c.sclKhz, 0.05, 'kHz'));
rows.push(check('S3 I2C pads: address byte = 0x78 (0x3C write)', 0x78, i2c.addrByte, 0, 'raw'));
rows.push(check('S3 I2C pads: START and STOP seen', 1, (i2c.starts > 0 && i2c.stops > 0) ? 1 : 0, 0, 'bool'));
rows.push(check('S3 LEDC output: high time = 250 us at 25% duty', 0.25, g5.high, 0.05, 'ms'));
fs.writeFileSync('results-toggle-s3.json', JSON.stringify({ start, g4, g5, g4wall, g5wall, i2c, rows }, null, 1));
