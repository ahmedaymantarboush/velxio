// Shared helpers: open the real app, load a .vlx through the toolbar, optionally stub /compile with a prebuilt image.
import puppeteer from 'puppeteer-core';
import fs from 'fs';
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const SHOTS = process.env.SHOTS || '/downloads/shots/acc';
fs.mkdirSync(SHOTS, { recursive: true });
export async function openApp({ project, flash, hex, extraArgs = [] }) {
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--window-size=1600,1000',
      '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', ...extraArgs],
    defaultViewport: { width: 1600, height: 1000 } });
  const page = await browser.newPage();
  const result = flash ? { success: true, binary_content: fs.readFileSync(flash).toString('base64'), stdout: '', stderr: '' }
    : hex ? { success: true, hex_content: fs.readFileSync(hex, 'utf-8'), stdout: '', stderr: '' } : null;
  if (result) {
    await page.setRequestInterception(true);
    page.on('request', req => {
      const u = req.url();
      if (u.includes('/compile/start')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ job_id: 'acc' }) });
      if (u.includes('/compile/status/')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: 'done', stdout: '', result }) });
      req.continue();
    });
  }
  await page.goto('http://127.0.0.1:5173/editor', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(8000);
  await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === '\u00d7'); if (b) b.click(); });
  await sleep(300);
  const inputs = await page.$$('input[type=file]');
  let target = null;
  for (const h of inputs) { const acc = await (await h.getProperty('accept')).jsonValue(); if ((acc || '').includes('.vlx')) target = h; }
  await target.uploadFile(project);
  await sleep(2200);
  await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === 'Load'); if (b) b.click(); });
  await sleep(3000);
  await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === 'Cancel'); if (b) b.click(); });
  await sleep(600);
  return { browser, page };
}
export const run = (page) => page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /^Run\b/i.test((x.getAttribute('title') || '').trim())); if (b) b.click(); return !!b; });
// Snapshot of the analog engine's last solve, as the app itself holds it.
export const electrical = (page) => page.evaluate(() => {
  const s = window.__velxioStores?.useElectricalStore?.getState?.();
  if (!s) return null;
  const pm = {}; if (s.pinNetMap) for (const [k, v] of s.pinNetMap) pm[k] = v;
  return { nodeVoltages: s.nodeVoltages, branchCurrents: s.branchCurrents, pinNetMap: pm, mode: s.analysisMode,
    converged: s.converged, error: s.error, netlist: (s.submittedNetlist || '').slice(0, 3000),
    hasStep: !!s.stepWaveforms, hasTime: !!s.timeWaveforms };
});
export const shot = (page, name, clip) => page.screenshot({ path: `${SHOTS}/${name}.png`, ...(clip ? { clip } : {}) });
// pass/fail row
export function check(name, expected, measured, tolRel, unit = '', tolAbs = 0) {
  const err = Math.abs(measured - expected);
  const pass = Number.isFinite(measured) && err <= Math.max(Math.abs(expected) * tolRel, tolAbs);
  const row = { name, expected, measured, unit, tol: `${(tolRel * 100).toFixed(1)}%${tolAbs ? ` or ${tolAbs}` : ''}`, errPct: expected ? (err / Math.abs(expected)) * 100 : err, pass };
  console.log('ROW ' + JSON.stringify(row));
  return row;
}
