// Fails when the committed frontend/public/sitemap.xml is not what the
// generator produces from the current route tables.
//
// The build used to regenerate this file in place, which meant a stale
// committed copy could never be noticed: every build silently replaced it and
// shipped the fresh one. The generator now writes only where it is told
// (--out), the build leaves the committed file alone, and this check is what
// keeps it fresh.
//
// Run: node scripts/check-sitemap-fresh.mjs
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const committedPath = join(root, 'frontend/public/sitemap.xml');
const generator = join(root, 'frontend/scripts/generate-sitemap.mjs');
const FIX = 'cd frontend && npm run generate:sitemap';

const clip = (line) => (line.length > 200 ? `${line.slice(0, 200)}…` : line);

function fail(lines) {
  console.error(lines.join('\n'));
  console.error(`\nsitemap.xml is stale. Fix it with: ${FIX}`);
  console.error('then commit frontend/public/sitemap.xml.');
  process.exit(1);
}

// The first place the two files diverge, with a little context, so the CI log
// shows the change without opening anything.
export function describeDrift(committed, generated, context = 3) {
  const a = committed.split('\n');
  const b = generated.split('\n');
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const lines = [
    `sitemap: committed file does not match what the generator produces`,
    `(committed ${a.length} lines, generated ${b.length} lines; first difference at line ${i + 1})`,
    '',
  ];
  for (let j = Math.max(0, i - context); j < i; j++) lines.push(`  ${clip(a[j])}`);
  for (let j = i; j < Math.min(a.length, i + 20); j++) lines.push(`- ${clip(a[j])}`);
  for (let j = i; j < Math.min(b.length, i + 20); j++) lines.push(`+ ${clip(b[j])}`);
  return lines;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tmp = mkdtempSync(join(tmpdir(), 'sitemap-fresh-'));
  const generatedPath = join(tmp, 'sitemap.xml');
  let generated;
  try {
    mkdirSync(tmp, { recursive: true });
    execFileSync(process.execPath, [generator, '--out', generatedPath], {
      cwd: join(root, 'frontend'),
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    generated = readFileSync(generatedPath, 'utf8');
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    console.error(`sitemap: the generator failed, so freshness cannot be checked: ${err.message}`);
    process.exit(1);
  }
  rmSync(tmp, { recursive: true, force: true });

  let committed;
  try {
    committed = readFileSync(committedPath, 'utf8');
  } catch {
    fail([`sitemap: ${relative(root, committedPath)} is missing.`]);
  }

  if (committed === generated) {
    const urls = (generated.match(/<loc>/g) ?? []).length;
    console.log(`sitemap: ${relative(root, committedPath)} matches the generator (${urls} URLs)`);
    process.exit(0);
  }
  fail(describeDrift(committed, generated));
}
