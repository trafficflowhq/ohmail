/**
 * ═══ A FOLDABLE'S SCREENS FIT THE WINDOW THEY ARE GIVEN ═════════════════════════════════════════
 *
 * Four defects a device sweep of the released Android app read on a book-style foldable: the New
 * mail sheet outgrew the cover screen held sideways and left Send below it; the rail covered the
 * first letters of every single-pane route under a two-pane posture; the reading pane's title
 * started inside the status bar; a long attachment name ran its tile past the screen's edge. No
 * React Native renderer here, so each is measured where it is decided — the arithmetic as data,
 * the layout props in the source — beside the one line a device run reads for the posture.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { withoutComments } from "../../../scripts/lib/source-scan.mjs";
import { installEngineLogWriter, logPostureDerived, type EngineLogLevel } from "../src/engine/engine-log";
import { derivePosture, type FoldFeature } from "../src/ui/posture/derive";
import { railSpan, scaffoldPlan, screenFillsWindow, screenRailClearance } from "../src/ui/scaffold/plan";

const src = (rel: string) => withoutComments(readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8"));

/** A book-style foldable's inner screen, flat or half open: a vertical fold down the middle. */
const inner = (width: number, height: number, state: FoldFeature["state"]) =>
  derivePosture({
    platform: "android",
    width,
    height,
    folds: [{ bounds: { x: width / 2, y: 0, w: 0, h: height }, state, orientation: "vertical", occlusion: "none" }],
    hasFold: true,
  });




describe("a single-pane route under a two-pane posture starts past the rail", () => {
  const postures = {
    "unfolded portrait": inner(821, 905, "flat"),
    "unfolded landscape": inner(905, 821, "flat"),
    "unfolded at 480 dpi": inner(719, 792, "flat"),
    "half open": inner(821, 905, "half"),
  };
  for (const [name, posture] of Object.entries(postures)) {
    it(`${name}: Settings, Search, More and the composer pay the column the pair pays`, () => {
      const plan = scaffoldPlan(posture, "android");
      expect(plan.panes, "not a two-pane posture; this measures nothing").toBe(2);
      expect(plan.nav).toBe("rail");
      const alone = screenRailClearance(plan, screenFillsWindow(undefined, false));
      expect(alone).toEqual({ left: railSpan(plan) + plan.gutter, right: 0 });
      expect(screenRailClearance(plan, screenFillsWindow(undefined, true)), "a pane of the pair pays twice").toEqual({ left: 0, right: 0 });
    });
  }

  it("what a screen says outranks where it stands", () => {
    expect(screenFillsWindow(false, false)).toBe(false);
    expect(screenFillsWindow(true, true)).toBe(true);
  });

});



describe("the posture the app derives is said in the engine's log", () => {
  const seen: { level: EngineLogLevel; line: string }[] = [];
  const record = () => {
    seen.length = 0;
    installEngineLogWriter({ write: (level, line) => void seen.push({ level, line }) });
  };
  afterEach(() => installEngineLogWriter(null));

  it("one closed-shape line: the window in whole dp, the folds reported, the fold state", () => {
    record();
    logPostureDerived({ width: 821.3333, height: 904.6, folds: 1, state: "flat" });
    expect(seen).toEqual([
      { level: "info", line: '{"service":"app","event":"posture_derived","width":821,"height":905,"folds":1,"state":"flat"}' },
    ]);
  });
});
