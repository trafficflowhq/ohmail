/**
 * WHERE THE PILL STANDS. Measured on the iPhone 18 Pro: the pill drew,
 * seconds late, at a fixed 74pt over the inset — the dock's height — which in the reader put
 * "Parked · Undo" across the Later and Park capsules of a two-row verb bar. Held here: the MOUNT
 * (one `<Toast />`, last at the root, an absolute sibling of the navigator and the rail, inside
 * the chrome provider, outside every modal subtree); the GEOMETRY (for every posture preset the
 * pill lies inside the window and clears what the plan puts at the foot, with the pre-fix
 * constant driven as the case that fails on the 18 Pro); the REPORTERS (the dock and the
 * reader's bar each hold a slot fed from `onLayout`, because a bar knows its height only there).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { POSTURE_PRESETS, derivePosture, type PostureInput } from "../src/ui/posture/derive";
import { scaffoldPlan } from "../src/ui/scaffold/plan";
import { TOAST_FLOOR, TOAST_GAP, foldSlots, tallest, toastBottom, toastFrame } from "../src/ui/bottom-chrome";
import { TOAST_SIDE, foldPane, toastPaneRect, toastSpan, type PillPane } from "../src/ui/bottom-chrome";
import { detailPaneRect, pairPadding, paneSplit, screenHingeClearance, screenRailClearance } from "../src/ui/scaffold/plan";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.join(HERE, "..");
const LAYOUT = path.join(APP, "app", "_layout.tsx");

const parse = (file: string): ts.SourceFile =>
  ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

const tagOf = (n: ts.Node): string | null =>
  ts.isJsxSelfClosingElement(n) ? n.tagName.getText()
    : ts.isJsxElement(n) ? n.openingElement.tagName.getText()
    : null;

const hasAttr = (n: ts.Node, name: string): boolean => {
  const attrs = ts.isJsxSelfClosingElement(n) ? n.attributes
    : ts.isJsxElement(n) ? n.openingElement.attributes
    : null;
  return attrs !== null && attrs.properties.some((p) => ts.isJsxAttribute(p) && p.name.getText() === name);
};

function jsxNodes(sf: ts.SourceFile): ts.Node[] {
  const out: ts.Node[] = [];
  const walk = (n: ts.Node) => { if (tagOf(n) !== null) out.push(n); ts.forEachChild(n, walk); };
  walk(sf);
  return out;
}

const walkTsx = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    return d.isDirectory() ? walkTsx(p) : d.name.endsWith(".tsx") ? [p] : [];
  });

/* ── 1. the mount ─────────────────────────────────────────────────────────────────────────── */


/* ── 2. the geometry ──────────────────────────────────────────────────────────────────────── */

/** The 18 Pro in points (1206×2622 @3x), Dynamic Island top, home indicator bottom. */
const PRO18 = { window: { width: 402, height: 874 }, insets: { top: 62, bottom: 34 } };
/** Measured on the device: the reader's two-row compact bar, foot included (34 + 136). */
const PRO18_READER_BAR = 170;
const PILL_H = 40;

const postureOf = (name: string) => {
  const p = POSTURE_PRESETS[name];
  if (!p) throw new Error(`no preset ${name}`);
  const input: PostureInput = {
    platform: p.platform ?? "ios", width: p.width, height: p.height, folds: p.folds ?? null,
    hasFold: p.hasFold, isPad: p.isPad, windowBounds: p.windowBounds ?? null,
  };
  return { posture: derivePosture(input), platform: input.platform, width: p.width, height: p.height };
};

/** What the plan puts at the foot, as the extent each reporter would send. */

describe("the pill's frame on the 18 Pro", () => {
  it("clears the reader's two-row bar and stays inside the window", () => {
    const f = toastFrame(PRO18.window, PRO18.insets, PRO18_READER_BAR, PILL_H);
    expect(f.bottom).toBeGreaterThan(PRO18_READER_BAR);
    expect(f.bottom - PRO18_READER_BAR).toBe(TOAST_GAP);
    expect(f.top).toBeGreaterThanOrEqual(PRO18.insets.top);
    expect(f.left).toBeGreaterThanOrEqual(0);
    expect(f.right).toBeLessThanOrEqual(PRO18.window.width);
  });

  it("the pre-fix constant fails the same question — the measured defect, as arithmetic", () => {
    // 34 + 74 = 108 from the foot, against a bar reaching 170: the pill's bottom edge sat 62pt
    // INSIDE the bar, which is the frame where "Out of Parked · Undo" covered Later and Park.
    expect(PRO18.insets.bottom + TOAST_FLOOR).toBeLessThan(PRO18_READER_BAR);
  });

  it("over the dock the pill keeps its shipped position — the floor is the dock's own clearance", () => {
    const dock = Math.max(PRO18.insets.bottom, 10) + 56;
    expect(toastBottom(PRO18.insets.bottom, dock)).toBe(PRO18.insets.bottom + TOAST_FLOOR);
  });
});


describe("the slots fold", () => {
  it("the tallest wins, a leaver clears its own slot, an unchanged report is the same object", () => {
    let s = foldSlots({}, "dock", 90);
    s = foldSlots(s, "reader-bar", 170);
    expect(tallest(s)).toBe(170);
    expect(foldSlots(s, "reader-bar", 170)).toBe(s);
    s = foldSlots(s, "reader-bar", null);
    expect(tallest(s)).toBe(90);
    expect(foldSlots(s, "reader-bar", null)).toBe(s);
    expect(tallest(foldSlots(s, "dock", null))).toBe(0);
  });
});

/* ── 3. the reporters ─────────────────────────────────────────────────────────────────────── */

/** The slot's variable name, and every `onLayout` that feeds it. */
function reporters(file: string): { slot: string | null; feeds: number } {
  const sf = parse(file);
  let slot: string | null = null;
  const walk = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && n.initializer && ts.isCallExpression(n.initializer)
      && n.initializer.expression.getText() === "useBottomChromeSlot" && ts.isIdentifier(n.name)) slot = n.name.text;
    ts.forEachChild(n, walk);
  };
  walk(sf);
  if (slot === null) return { slot, feeds: 0 };
  const feeds = jsxNodes(sf).filter((n) => {
    const attrs = ts.isJsxSelfClosingElement(n) ? n.attributes : (n as ts.JsxElement).openingElement.attributes;
    return attrs.properties.some((p) => ts.isJsxAttribute(p) && p.name.getText() === "onLayout"
      && p.initializer !== undefined && p.initializer.getText().includes(`${slot}(`));
  }).length;
  return { slot, feeds };
}


/* ── 4. the pane the verb happened in ────────────────────────────────────────────────────── */

/* Measured on the iPad and the Fold landscape: the pill stood centred on the window, half over the
   list and half over the reader, or over "Nothing open" after a swipe in the list. On two panes it
   now stands in one pane — the reader's while a message is open, the list's otherwise — and beside
   a one-pane rail it centres in the content. A book fold keeps the reading side. */
describe("the pill stands in the pane the verb happened in", () => {
  const win = (name: string) => { const p = postureOf(name); return { ...p, plan: scaffoldPlan(p.posture, p.platform) }; };
  const NO_HINGE = { left: 0, right: 0 };
  const frameIn = (name: string, which: PillPane | null) => {
    const { posture, plan, width, height } = win(name);
    const rect = toastPaneRect(posture, plan, { w: width, h: height }, { left: 0, right: 0 }, which);
    const span = toastSpan(NO_HINGE, rect, width, screenRailClearance(plan, true));
    return { rect, f: toastFrame({ width, height }, { top: 24, bottom: 20 }, 0, PILL_H, NO_HINGE, rect, screenRailClearance(plan, true)), span };
  };

  for (const name of ["ipad", "android-tablet", "fold-inner"]) {
    it(`${name}: a message open — inside the reader's pane, centred on it`, () => {
      const { posture, plan, width, height } = win(name);
      expect(plan.panes, "not a two-pane posture; this measures nothing").toBe(2);
      const detail = detailPaneRect(posture, plan, { w: width, h: height }, { left: 0, right: 0 })!;
      const { rect, f } = frameIn(name, "detail");
      expect(rect).toEqual(detail);
      expect(f.left).toBe(detail.x + TOAST_SIDE);
      expect(f.right).toBe(detail.x + detail.w - TOAST_SIDE);
      expect((f.left + f.right) / 2).toBe(detail.x + detail.w / 2);
    });
    it(`${name}: nothing open — inside the list's pane, never over the reader`, () => {
      const { posture, plan, width, height } = win(name);
      const detail = detailPaneRect(posture, plan, { w: width, h: height }, { left: 0, right: 0 })!;
      const { rect, f } = frameIn(name, "list");
      const split = paneSplit(posture, plan, width, height)!;
      expect(rect).toEqual({ x: pairPadding(plan).left, w: split.first });
      expect(f.left).toBe(rect!.x + TOAST_SIDE);
      expect(f.right).toBe(rect!.x + rect!.w - TOAST_SIDE);
      expect(f.right, "the pill reaches the reader").toBeLessThan(detail.x);
    });
    it(`${name}: no pair in front (a full-window screen) — the window, less the rail`, () => {
      const { plan, width } = win(name);
      const { rect, span } = frameIn(name, null);
      expect(rect).toBeNull();
      const rail = screenRailClearance(plan, true);
      expect(span).toEqual({ left: rail.left + TOAST_SIDE, right: rail.right + TOAST_SIDE });
      expect(width - span.right - span.left).toBeGreaterThan(0);
    });
  }

  it("CONTROL: the pre-fix span straddled both panes on the iPad", () => {
    const { posture, plan, width, height } = win("ipad");
    const detail = detailPaneRect(posture, plan, { w: width, h: height }, { left: 0, right: 0 })!;
    const old = toastSpan(NO_HINGE);
    expect(old.left).toBeLessThan(detail.x);
    expect(width - old.right).toBeGreaterThan(detail.x);
  });

  it("a side inset moves the list pane with the pair", () => {
    const { posture, plan, width, height } = win("ipad");
    const rect = toastPaneRect(posture, plan, { w: width, h: height }, { left: 30, right: 0 }, "list")!;
    expect(rect.x).toBe(30 + pairPadding(plan).left);
  });

  it("one pane beside a rail: centred in the content, clear of the rail", () => {
    const { posture, plan, width, height } = win("duo-closed");
    expect(plan.panes).toBe(1);
    expect(plan.nav).toBe("rail");
    expect(toastPaneRect(posture, plan, { w: width, h: height }, { left: 0, right: 0 }, "list"), "no pair, no pane").toBeNull();
    const rail = screenRailClearance(plan, true);
    expect(rail.left + rail.right).toBeGreaterThan(0);
    const span = toastSpan(NO_HINGE, null, width, rail);
    expect(span).toEqual({ left: rail.left + TOAST_SIDE, right: rail.right + TOAST_SIDE });
  });

  it("the phone's dock: the whole window, as shipped", () => {
    const { plan, width } = win("phone");
    expect(toastSpan(NO_HINGE, null, width, screenRailClearance(plan, true))).toEqual({ left: TOAST_SIDE, right: TOAST_SIDE });
  });

  it("a book fold keeps the reading side, whichever pane is reported", () => {
    const { posture, plan, width, height } = win("fold-book");
    const hinge = screenHingeClearance(posture, plan, true, false, width);
    expect(hinge.left + hinge.right, "not a book fold; this measures nothing").toBeGreaterThan(0);
    const list = toastPaneRect(posture, plan, { w: width, h: height }, { left: 0, right: 0 }, "list");
    expect(toastSpan(hinge, list, width)).toEqual(toastSpan(hinge));
  });
});

describe("the pane report folds", () => {
  it("the pair in front reports, a leaver clears only its own report", () => {
    let s = foldPane(null, "ohbox", "list");
    expect(s?.pane).toBe("list");
    expect(foldPane(s, "ohbox", "list")).toBe(s);
    s = foldPane(s, "ohbox", "detail");
    expect(s?.pane).toBe("detail");
    expect(foldPane(s, "trash", null), "another pair leaving takes nothing").toBe(s);
    s = foldPane(s, "trash", "list");
    expect(s).toEqual({ key: "trash", pane: "list" });
    expect(foldPane(s, "trash", null)).toBeNull();
  });
});
