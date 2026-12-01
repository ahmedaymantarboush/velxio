import fs from 'fs';
import { openApp, sleep, run, shot, check } from './simlib.mjs';
const FX = '../../esp32s3-i2s-fixtures/out';
const FS = 8388607;
const SPLS = (process.argv.slice(2).length ? process.argv.slice(2) : ['74', '94', '104', '114']).map(Number);
const OUT = process.env.OUT || 'results-mic.json';
const rows = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf-8')) : [];
const grab = (page) => page.evaluate(() => (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /^I2S_RX blk=/.test(l)));
for (const spl of SPLS) {
  const { browser, page } = await openApp({ project: `projects/s3-mic-${spl}.vlx`, flash: FX + '/rx_mic.flash.bin' });
  await run(page);
  let lines = [];
  for (let i = 0; i < 60; i++) { await sleep(500); lines = await grab(page); if (lines.length > 200) break; }
  const seen = new Set();
  for (let k = 0; k < 6; k++) { for (const l of await grab(page)) seen.add(l); await sleep(600); }
  lines = [...seen];
  let peak = 0, sumsq = 0, cnt = 0, used = 0, silent = 0;
  for (const l of lines) {
    const m = l.match(/s24:\s*(.*)$/); if (!m) continue;
    const vals = m[1].trim().split(/\s+/).map(Number).filter(Number.isFinite);
    // the I2S channel starts ~90 blocks before the tone reaches the capsule; skip those silent blocks
    const bp = vals.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
    if (bp === 0) { silent++; continue; }
    used++;
    for (const v of vals) { peak = Math.max(peak, Math.abs(v)); sumsq += v * v; cnt++; }
  }
  const rms = Math.sqrt(sumsq / Math.max(cnt, 1));
  const expPeak = FS * Math.SQRT2 * Math.pow(10, (spl - 120) / 20);
  const expRmsDb = spl - 120;
  const measRmsDb = 20 * Math.log10(rms / FS);
  console.log('spl', spl, 'blocks', used, 'silentSkipped', silent, 'samples', cnt, 'peak', peak, 'rms', rms.toFixed(0), 'rmsDb', measRmsDb.toFixed(2));
  rows.push(check(`INMP441 ${spl} dB SPL 1 kHz: peak code = FS*sqrt(2)*10^((SPL-120)/20) = ${expPeak.toFixed(0)}`, expPeak, peak, 0.03, 'codes'));
  rows.push(check(`INMP441 ${spl} dB SPL: RMS = SPL-120 = ${expRmsDb} dBFS`, expRmsDb, measRmsDb, 0, 'dBFS', 0.5));
  await shot(page, `T7-inmp441-${spl}`);
  await browser.close();
}
fs.writeFileSync(OUT, JSON.stringify(rows, null, 1));
