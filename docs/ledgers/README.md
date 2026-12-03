# Known gaps ledger

`known-gaps.json` lists what the simulator does not model, written as what a user sees.
`node scripts/check-known-gaps.mjs` (CI: Known gaps ledger) fails on a duplicate id, a cited file
that is missing, an anchor that left its file, a source file that does not name its row id, or a
closed row with no history.

Adding a gap: write the row, put `known-gaps KG-xxx` in the comment next to the code, run the checker.
Closing a gap: set `status` to `closed` and add a `history` entry with the date and commit.
`pinnedBy` lists tests that fail if the gap changes. Empty means nothing pins it.
