IDS: F-134 F-018

## F-134

The invitation card let the saved calendar copy's older answer override a newer answer carried by the invitation. A regression test in `apps/webapp/test/reader-invitation-actions.test.tsx` reproduces the stale Yes state when the invitation now says Maybe.

The focused regression passed before and after the fix. The root TypeScript build, webapp typecheck, repository check, and public gate scan passed. The complete invitation test file was attempted twice. One run passed the selected cases, and the full run later hit the existing harness timeout and cascading cleanup failures under host load. Mobile and desktop type/build checks were not started while load exceeded the hardening threshold.


## Selection toolbar hit target

The independent check also found that a visible Back to top control can overlap More while mail is selected and the list is scrolled. The stream now hides Back to top while selection is active, leaving the selection actions reachable. The new regression is `packages/app/test/streams/stream-back-to-top.test.tsx`.

Follow-up checks after the independent-check fix passed the root TypeScript build, the focused invitation and stream regressions, and the public gate scan. The repository checker was rerun and refused on pre-existing deleted tests and their missing retirement rows in the branch comparison. No census or retirement data was changed.
