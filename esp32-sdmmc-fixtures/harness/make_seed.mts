// node --experimental-strip-types make_seed.mts OUT.b64   (builds the card image exactly as the app does)
import { buildFat16Image } from '../../frontend/src/utils/fatImage.ts';
import { writeFileSync } from 'node:fs';
const enc = new TextEncoder();
const img = buildFat16Image([
  { name: 'seed.txt', data: enc.encode('seed from host') },
  { name: 'MUSIC/a long track name.txt', data: enc.encode('x') },
]);
writeFileSync(process.argv[2], Buffer.from(img).toString('base64'));
console.error('seed image bytes', img.length);
