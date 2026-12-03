// Checks docs/ledgers/known-gaps.json so it cannot rot.
// Fails on: duplicate ids, a cited file that does not exist, an anchor that is
// gone from its file, a file that does not name the row id, a closed row with
// no history. Run: node scripts/check-known-gaps.mjs
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function checkLedger(ledger, root, read = (p) => readFileSync(p, 'utf8'), exists = existsSync) {
  const errors = [];
  const seen = new Set();
  const FIELDS = ['id', 'status', 'severity', 'symptom', 'where', 'nextStep', 'evidence'];
  for (const row of ledger.rows ?? []) {
    const id = row.id ?? '(no id)';
    for (const f of FIELDS) if (row[f] === undefined || row[f] === '') errors.push(`${id}: missing ${f}`);
    if (seen.has(id)) errors.push(`${id}: duplicate id`);
    seen.add(id);
    if (!['open', 'closed'].includes(row.status)) errors.push(`${id}: status must be open or closed`);
    if (!['high', 'medium', 'low'].includes(row.severity)) errors.push(`${id}: severity must be high, medium or low`);
    if (row.status === 'closed' && !(row.history?.length > 0)) errors.push(`${id}: closed with no history`);
    const files = [row.evidence, ...(row.pinnedBy ?? []), ...(row.where ?? []).map((w) => w.file)];
    for (const f of files) if (f && !exists(join(root, f))) errors.push(`${id}: cited file does not exist: ${f}`);
    if (row.status === 'open') {
      for (const w of row.where ?? []) {
        if (!exists(join(root, w.file))) continue;
        const text = read(join(root, w.file));
        if (!text.includes(w.anchor)) errors.push(`${id}: anchor not found in ${w.file}: ${w.anchor}`);
        if (!text.includes(id)) errors.push(`${id}: ${w.file} does not name the row id`);
      }
    }
  }
  return errors;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const ledger = JSON.parse(readFileSync(join(root, 'docs/ledgers/known-gaps.json'), 'utf8'));
  const errors = checkLedger(ledger, root);
  if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
  console.log(`known-gaps: ${ledger.rows.length} rows ok`);
}
