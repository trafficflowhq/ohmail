IDS: F-366

F-366 was not reproducible on this branch. The current base includes the passive-folder change that scans every admitted customer folder and leaves the overflow report empty. The reported boundary regression case, `reads mail in a customer folder past the old no-status boundary`, passes, along with the neighbouring passive-folder test file (19 tests passed). No product change was needed.

Disposition: wontfix because the finding is already fixed on origin/next and has no remaining fault to change in this batch.
