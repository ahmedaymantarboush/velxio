import { openApp, sleep, electrical, shot } from './simlib.mjs';
const { browser, page } = await openApp({ project: process.argv[2] });
await sleep(4000);
const e = await electrical(page);
console.log(JSON.stringify(e, null, 1).slice(0, 3500));
await shot(page, 'probe-' + process.argv[2].split('/').pop().replace('.vlx', ''));
await browser.close();
