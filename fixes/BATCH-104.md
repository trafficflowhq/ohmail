IDS: F-249

## F-249

Cause: copying an open quoted-history node converted it to an ordinary blockquote even when the paste returned to the same reply. The editor then treated the pasted copy as authored content and loaded the original history again, showing it twice.

Fix: preserve the quoted-history node when a paste replaces the same reply's existing history. Pasting into a different editor, or into a different history, continues to convert it to an ordinary quote.

Reproduction: added an editor regression test that copies the complete open reply and pastes it back, then checks that the history marker remains single and foldable.

Checks: pending.

## Verification

- Red test before the fix: the new same-reply paste case failed because copied HTML had an ordinary blockquote without the quoted-history marker.
- Focused tests: `npx vitest run packages/app/test/write/editor.test.tsx` (20 passed).
- `npx tsc -b` passed.
- Webapp typecheck passed with `npx tsc --noEmit -p apps/webapp/tsconfig.json`.
- Mobile typecheck passed with `npm run typecheck:mobile`.
- Desktop UI typecheck and engine build passed with `npm run ui:typecheck` and `npm run ui:build:engine`.
- `node tools/check.mjs --base origin/next` still refuses two pre-existing old-test baseline rows in `apps/webapp/test/write/letter.test.tsx` and `apps/webapp/test/write/reply.test.tsx`. No new finding was introduced.
- Gate scan admitted the signed commit with no leaks, secrets, addresses, or guard findings.
