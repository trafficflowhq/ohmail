# Mail layout comparison

Run `node test/visual/mail/check.mjs` from the repository root after the root install,
patches and Chromium installation. The check uses the mail components and the sync
activity browser fixture with invented mail. It needs no account or design checkout.

Each window is drawn in English and German, light and dark. The sender and address
must stay visible together in the resting, open and hovered rows. The message mark,
shield and action share a line. Touch recipients use the short chip. News normally
opens as a stream on a phone, so its row is drawn in isolation at that width.

The sync fixture uses the app's real loading state. The icon, progress bar and count
share a line in a 232 px desktop sidebar and in the phone header. The desktop checks
also cover grouped counts and the loading label shown while the total is unknown.
The card shows progress beside the downloading mailbox and keeps its actions below
the mailbox list. The phone opens the same information in a sheet. Its header
uses the app's 48 px touch target. The comparison keeps the full target in the
picture against the design's 44 px control and checks the touch height separately.

Chromium runs at device scale one with a fixed clock in UTC, reduced motion and
animations and transitions disabled. Each view waits for fonts and layout before
measurement. Each run reports a digest of the measured pictures for repeatability.

The comparison also samples each Chromium screenshot on a grid of twelve columns
and six rows. Each cell records mean luma, red minus luma and blue minus luma.
A change in luma counts twice as much as a change in either colour component.
Averaging over an area tolerates antialiasing and differences in the sample text.
The maximum mean difference is 22 on the byte scale, or 28 for Ohbox and
the rail where avatars and actions differ. Line breaks and excess height fail
independently of the picture score.

## Updating the reference

A reference change represents a visible design decision. Get explicit approval for
the proposed appearance and record it in the review notes before updating. Use a
reviewed revision of the design checkout containing only invented sample data.
For just the sync card and rail, capture the chosen download state from the sync
activity page. The other samples are preserved. Omit `--sync-only` only when the
entire set is approved for replacement.

```sh
node test/visual/mail/capture.mjs "$DESIGN_CHECKOUT" "$APPROVED_REVISION" --sync-only
git diff -- test/visual/mail/reference.json
node test/visual/mail/check.mjs
```

Capture reads a Git archive and serves it privately on loopback. Inspect the changed
states at their recorded sizes against the approved rendering, including both themes
and languages. Review the dimensions, picture changes and source revision together.
The comparison never records a new reference from the application.
