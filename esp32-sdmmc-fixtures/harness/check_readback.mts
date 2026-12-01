// node --experimental-strip-types check_readback.mts IMG   (lists files the way the SD panel does)
import { readFat16Image } from '../../frontend/src/utils/fatImage.ts';
import { readFileSync } from 'node:fs';
const files = readFat16Image(new Uint8Array(readFileSync(process.argv[2])));
for (const f of files) console.log('PANEL_FILE', f.name, f.data ? new TextDecoder().decode(f.data) : '');
