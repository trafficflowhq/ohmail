/** @vitest-environment jsdom */
/**
 * MORE'S PILE ENTRIES OPEN THEIR OWN PILE: Answer Later, Parked and Resurface each push the Piles
 * screen naming their pile, and the screen given a pile shows that pile alone under its title.
 * Without a pile it stays the three-pile screen. On two panes the entry opens the pile beside More's
 * rows instead, and the Piles screen shown full-screen there moves into that pane. Rendered through
 * React DOM with the world and the screen primitives stood in.
 */
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Copy } from "../src/copy";
import { pileParam } from "../src/state/model";

vi.mock("react-native", async () => ({ ...(await import("./_rendered-dom")).rnDom }));
vi.mock("../src/ui/base", async () => {
  const { rnDom } = await import("./_rendered-dom");
  const box = (p: { children?: ReactNode }) => createElement("div", null, p.children);
  return {
    Screen: box, Panel: box, Rule: () => null, TagDot: () => null,
    Scroller: (p: { head?: ReactNode; children?: ReactNode }) => createElement("div", null, p.head, p.children),
    Badge: (p: { children?: ReactNode }) => createElement("i", null, p.children),
    Section: (p: { children?: ReactNode }) => createElement("h2", null, p.children),
    TapRow: (p: { children?: ReactNode; onPress?: () => void; selected?: boolean }) =>
      createElement("div", { "data-rn": "Pressable", "data-selected": p.selected ? "" : undefined, onClick: p.onPress }, p.children),
    Txt: (p: { variant?: string; children?: ReactNode }) => createElement("span", { "data-variant": p.variant }, p.children),
  };
});
vi.mock("../src/theme", () => ({
  useTheme: () => ({ c: new Proxy({}, { get: () => "#000" }), radius: { card: 8 }, lift: () => ({}) }),
}));
vi.mock("../src/ui/ErrorBoundary", () => ({ SurfaceBoundary: (p: { children?: ReactNode }) => p.children }));
vi.mock("../src/i18n/LocaleProvider", () => ({ useLocale: () => "en" }));
vi.mock("../src/ui/Skeleton", () => ({ SkeletonList: () => null }));
vi.mock("../src/ui/Icon", () => ({ Icon: () => null }));
const route = vi.hoisted(() => ({ params: {} as Record<string, string>, push: vi.fn(), dismissTo: vi.fn() }));
vi.mock("expo-router", () => ({
  router: { push: (to: unknown) => route.push(to), dismissTo: (to: unknown) => route.dismissTo(to) },
  useLocalSearchParams: () => route.params,
  useIsFocused: () => true,
}));
/* A phone in portrait, one pane; a test may open it to the foldable's two panes. */
const win = { width: 412, height: 915, hasFold: false };
vi.mock("../src/ui/posture", async () => {
  const d = await import("../src/ui/posture/derive");
  const usePosture = () => d.derivePosture({ width: win.width, height: win.height, folds: [], platform: "android", hasFold: win.hasFold });
  return { ...d, usePosture };
});

const pile = (kind: string, title: string, items: string[]) => ({
  kind, title, note: `${title} note`,
  items: items.map((id) => ({ id, messageId: id, title: `from ${id}`, subtitle: "", preview: "" })),
});
const world = {
  boot: { settled: true, syncFailure: null },
  pilesMeta: "3 waiting",
  piles: [pile("replyLater", Copy.replyLater, ["a"]), pile("setAside", Copy.setAside, ["b"]), pile("resurface", Copy.resurface, ["c"])],
  tags: [], folders: { enabled: false }, drafts: [], scheduled: [], trash: { available: false },
  actions: {},
};

const { mount } = await import("./_rendered-dom");

const titles = (el: HTMLElement) => [...el.querySelectorAll('[data-variant="pileTitle"]')].map((n) => n.textContent);
const heading = (el: HTMLElement) => el.querySelector('[data-variant="h1"]')?.textContent;

afterEach(() => {
  route.params = {}; route.push.mockReset(); route.dismissTo.mockReset();
  Object.assign(win, { width: 412, height: 915, hasFold: false });
});

describe("a pile route param", () => {
  it("names a pile or nothing", () => {
    expect(["replyLater", "setAside", "resurface"].map(pileParam)).toEqual(["replyLater", "setAside", "resurface"]);
    expect([undefined, "", "triage", ["setAside"], "SetAside"].map(pileParam)).toEqual([null, null, null, null, null]);
  });
});



