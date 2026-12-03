import test from 'node:test';
import assert from 'node:assert/strict';
import { checkLedger } from './check-known-gaps.mjs';

const row = (o = {}) => ({ id: 'KG-1', status: 'open', severity: 'low', symptom: 's', nextStep: 'n',
  evidence: 'a.ts', where: [{ file: 'a.ts', anchor: 'gap KG-1' }], pinnedBy: [], history: [], ...o });
const run = (rows, files = { 'a.ts': 'gap KG-1' }) =>
  checkLedger({ rows }, '/r', (p) => files[p.slice(3)], (p) => p.slice(3) in files);

test('a good ledger passes', () => assert.deepEqual(run([row()]), []));
test('duplicate ids fail', () => assert.match(run([row(), row()]).join(), /duplicate id/));
test('a missing cited file fails', () => assert.match(run([row({ evidence: 'gone.ts' })]).join(), /does not exist: gone.ts/));
test('a missing pinnedBy file fails', () => assert.match(run([row({ pinnedBy: ['t.ts'] })]).join(), /does not exist: t.ts/));
test('closed without history fails', () => assert.match(run([row({ status: 'closed' })]).join(), /closed with no history/));
test('closed with history passes', () => assert.deepEqual(run([row({ status: 'closed', history: [{ date: '2026-12-03', ref: 'abc' }] })]), []));
test('a vanished anchor fails', () => assert.match(run([row()], { 'a.ts': 'KG-1 only' }).join(), /anchor not found/));
test('a file that does not name the id fails', () => assert.match(run([row()], { 'a.ts': 'gap' }).join(), /does not name the row id/));
test('a missing field fails', () => assert.match(run([row({ symptom: '' })]).join(), /missing symptom/));
test('a missing nextStep fails', () => assert.match(run([row({ nextStep: undefined })]).join(), /missing nextStep/));
test('an unknown status fails', () => assert.match(run([row({ status: 'wip' })]).join(), /status must be open or closed/));
test('an unknown severity fails', () => assert.match(run([row({ severity: 'critical' })]).join(), /severity must be high, medium or low/));
