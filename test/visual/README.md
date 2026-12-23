# Visual tour

From a checkout with both installs, patches applied and Chromium installed, build the two apps and
run the same checks as CI.

```sh
npm run build
(cd apps/webapp && OHMAIL_FLAVOR=selfhost NEXT_PUBLIC_GITHUB_STARS=1 npx --offline next build)
(cd apps/desktop && npm run ui:build:engine)
node test/visual/run.mjs
```

To reproduce one set of screenshots, run `node test/visual/run.mjs desktop 1024 de` or
`node test/visual/run.mjs web 390 en`. Results are under `build/visual/<app>/<width>/<language>`.
Each entry in `results.json` names the corresponding PNG. An empty array means all checks passed.
CI keeps the report and images for one day.

The tour drives the built Next application and the desktop window bundle in Chromium. The browser
supplies the desktop shell commands and a small synthetic API in place of an account. The desktop
build selects its own messages. A fresh browser context separates full, empty and signed-out states.
The 390 px cases exercise the touch layout. Run `npx vitest run test/visual/guard.test.ts --hookTimeout 90000`
for the browser fixtures that prove each check can fail.

At 390 px in English the web run also presses the browser's Back through open menus, chosen letters and a reply
(`back-step.mjs`). `node test/visual/back-step.mjs` runs that part alone.

Add a visit in `tour.mjs` for every new place and its primary states. Wait for evidence of the requested
state before taking the picture. Keep synthetic data in `world.mjs` and use the same answers on both
surfaces. Every visit runs all checks, including when a required control never appears.

The guard uses visible words, text ranges, clipping ancestors and hit testing. For icon controls it
requires an accessible name and a visible glyph or swatch. Intentional ellipses and multi-line
clamps are allowed. The toast budget is one line on a window and two on a phone. The Action
settings visit also narrows an open window to catch a pane that no longer fits. A failed visit,
unexpected API request, browser exception or missing translation also fails the run. Screens are
still captured after a failure so the report covers the rest of the tour.

The landing build runs the tour after the independent desktop smoke, using the same window bundle.
The CI web build runs it on the release candidate as well. A failed step fails its job. Reproduce
the browser and workflow tests together with
`npx vitest run --hookTimeout 90000 test/visual/guard.test.ts test/pr-build-scope.test.ts`.

When changing navigation, update the expected entries in `guard.mjs` and the visits in `tour.mjs`.
The expected entries depend on the surface and width. The menu itself supplies the clicks. Each
empty pile must show a settled list at the requested route. Every visit checks the document language,
including both screens before sign-in.

For the calendar preview, run `OHCAL_VIEWS=mail-patterns node test/visual/run.mjs web` after the web
build. It uses the local calendar fixture in English and German at 360, 390, 412 and 1440 pixels.
The local server reads the switch when rendering the mailbox.
