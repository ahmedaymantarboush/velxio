// S3 I2C pad edges (VELXIO_I2C_EDGES=1): decode SDA/SCL from the pad edges (QEMU virtual-time stamps)
// and compare with what the i2c_master_probe fixture prints. Run: node i2cEdges.mjs <port 0|1>
// Needs ../../esp32s3-i2s-fixtures/out/i2c_master_probe_port{0,1}.flash.bin, project s3-parts (SH1106 0x3C,
// PN532 0x24, OV2640 0x30 on the bus) and the server started with VELXIO_I2C_EDGES=1 VELXIO_ICOUNT_SHIFT=4.
import fs from 'fs';
import { openApp, sleep, run, shot, check } from './simlib.mjs';
const port = Number(process.argv[2] || 0);
const FLASH = `../../esp32s3-i2s-fixtures/out/i2c_master_probe_port${port}.flash.bin`;
if (!fs.existsSync(FLASH)) { console.error('fixture not built: ' + FLASH); process.exit(2); }
const { browser, page } = await openApp({ project: 'projects/s3-parts.vlx', flash: FLASH });
await run(page);
await page.waitForFunction(() => !!window.__velxioStores?.getBoardSimulator('esp32-s3-1')?.bridge, { timeout: 20000 });
await page.evaluate(() => {
  const br = window.__velxioStores.getBoardSimulator('esp32-s3-1').bridge;
  window.__edges = [];
  const prev = br.onPinChangeWithTime;
  br.onPinChangeWithTime = (pin, st, t) => { if (pin === 8 || pin === 9) window.__edges.push([pin, st ? 1 : 0, t]); if (prev) prev(pin, st, t); };
});
let lines = [];
for (let i = 0; i < 40; i++) {
  await sleep(1000);
  lines = await page.evaluate(() => (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /^I2CF_/.test(l)));
  if (lines.some(l => l.startsWith('I2CF_PN532'))) break;
}
await sleep(1500);
const edges = await page.evaluate(() => window.__edges);
await shot(page, `T12-i2c-edges-port${port}`);
await browser.close();
// decoder
const e = edges.slice().sort((a, b) => a[2] - b[2]);
let sda = 1, scl = 1; const frames = []; let cur = null; const rises = [];
const flush = () => { if (cur) { frames.push(cur); cur = null; } };
const finishByte = (c) => { if (c.bits.length >= 9) { const b = c.bits.slice(0, 8).reduce((a, x) => (a << 1) | x, 0); c.bytes.push({ b, nack: c.bits[8] }); c.bits = []; } };
for (const [pin, st, t] of e) {
  if (pin === 9) {
    if (st && !scl) { rises.push(t); if (cur) { cur.bits.push(sda); finishByte(cur); } }
    scl = st;
  } else {
    if (scl && sda && !st) { if (cur) { cur.restarts++; cur.bytes.push('Sr'); cur.bits = []; } else cur = { bytes: [], bits: [], restarts: 0, t }; }
    else if (scl && !sda && st) flush();
    sda = st;
  }
}
const fmt = f => f.bytes.map(x => x === 'Sr' ? 'Sr' : x.b.toString(16).padStart(2, '0') + (x.nack ? '!' : '')).join(' ');
console.log('edges', e.length, 'frames', frames.length);
frames.slice(0, 24).forEach(f => console.log('  ', fmt(f)));
const d = []; for (let i = 0; i + 1 < rises.length; i++) { const x = rises[i + 1] - rises[i]; if (x < 0.05) d.push(x); }
const med = d.slice().sort((a, b) => a - b)[Math.floor(d.length / 2)];
const khz = d.length ? 1 / med : NaN; // median: the few short deltas are STOP-to-START rises, not bit clocks
if (process.env.DBG) console.log("deltas", d.slice(0, 40).map(x => x.toFixed(4)).join(" "));
const has = (pred) => frames.some(pred);
const A = (f) => f.bytes[0] && f.bytes[0].b;
const rows = [];
rows.push(check(`port ${port}: SCL frequency = 100 kHz`, 100, khz, 0.05, 'kHz'));
rows.push(check(`port ${port}: probe 0x30 (not on this bus): addr byte 0x60 NACKed, frame is 1 byte`, 1, has(f => f.bytes.length === 1 && A(f) === 0x60 && f.bytes[0].nack) ? 1 : 0, 0, 'bool'));
rows.push(check(`port ${port}: probe 0x3C write: addr byte 0x78 ACKed (SH1106 wired)`, 1, has(f => f.bytes.length === 1 && A(f) === 0x78 && !f.bytes[0].nack) ? 1 : 0, 0, 'bool'));
rows.push(check(`port ${port}: probe 0x50 (nothing there): 0xA0 NACKed`, 1, has(f => f.bytes.length === 1 && A(f) === 0xa0 && f.bytes[0].nack) ? 1 : 0, 0, 'bool'));
rows.push(check(`port ${port}: multi-byte write to 0x3C: 78 00 ae and 78 00 af, all ACKed`, 1, (has(f => f.bytes.length === 3 && A(f) === 0x78 && f.bytes[1].b === 0 && f.bytes[2].b === 0xae && f.bytes.every(x => !x.nack)) && has(f => f.bytes.length === 3 && A(f) === 0x78 && f.bytes[2].b === 0xaf)) ? 1 : 0, 0, 'bool'));
rows.push(check(`port ${port}: 9-byte write to PN532: 0x48 + 00 00 ff 02 fe d4 02 2a 00, all ACKed`, 1, has(f => f.bytes.length === 10 && A(f) === 0x48 && [0x00, 0x00, 0xff, 0x02, 0xfe, 0xd4, 0x02, 0x2a, 0x00].every((v, i) => f.bytes[i + 1].b === v) && f.bytes.every(x => !x.nack)) ? 1 : 0, 0, 'bool'));
// repeated start: transmit_receive reg 0x0a, read 1 byte
const rs = frames.find(f => f.restarts === 1 && A(f) === 0x78 && f.bytes[1] && f.bytes[1].b === 0x00 && f.bytes[2] === 'Sr');
rows.push(check(`port ${port}: repeated START frame (0x3C: write 0x00, Sr, 0x79, read 1)`, 1, rs ? 1 : 0, 0, 'bool'));
const txrxPrinted = lines.map(l => l.match(/I2CF_OLED_TXRX val=0x([0-9a-f]+)/)).find(Boolean);
if (rs) { const rd = rs.bytes[rs.bytes.length - 1]; rows.push(check(`port ${port}: read byte on SDA = value the firmware printed`, parseInt(txrxPrinted[1], 16), rd.b, 0, 'raw')); rows.push(check(`port ${port}: master NACKs the last read byte`, 1, rd.nack ? 1 : 0, 0, 'bool')); }
else rows.push(check(`port ${port}: read byte on SDA = value the firmware printed`, txrxPrinted ? parseInt(txrxPrinted[1], 16) : -1, NaN, 0, 'raw'));
const pn = lines.map(l => l.match(/I2CF_PN532 .*bytes=([0-9a-f ]+)/)).find(Boolean);
const rf = frames.find(f => f.bytes.length === 9 && A(f) === 0x49);
rows.push(check(`port ${port}: PN532 read: address byte 0x49 ACKed, last read byte NACKed by master`, 1, rf && !rf.bytes[0].nack && rf.bytes[8].nack ? 1 : 0, 0, 'bool'));
if (pn && rf) rows.push(check(`port ${port}: PN532 8-byte read on SDA = bytes the firmware printed`, 1, rf.bytes.slice(1).map(x => x.b.toString(16).padStart(2, '0')).join(' ') === pn[1].trim().split(/\s+/).map(x => x.padStart(2, '0')).join(' ') ? 1 : 0, 0, 'bool'));
else rows.push(check(`port ${port}: PN532 8-byte read on SDA = bytes the firmware printed`, 1, 0, 0, 'bool'));
fs.writeFileSync(`results-i2c-edges-port${port}.json`, JSON.stringify({ lines, frames: frames.slice(0, 40).map(fmt), khz, rows }, null, 1));
