/** @vitest-environment jsdom */
/**
 * NEWS AND RECEIPTS READ ONLY WHAT RESTS ON SCREEN, rendered: both streams over the real
 * MailList. The list stand-in mounts the window of rows the test names (the first sixteen always,
 * and three screens around the view), each inside MailList's own cell, lays every mounted cell out
 * where its row stands now, and hands the test the list's scroll reports. A report with no finger
 * on the screen is the list's own: holding the place while letters arrive above, the place coming
 * back on a tab return, the glide of a fling.
 */
import { createElement as h, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** `at`: where the list stands, by its last report or the last scroll it was told. */
const win = vi.hoisted(() => ({ ids: null as null | string[], scroller: null as any, held: "", scrolls: [] as number[], at: 0, view: null as any }));
const foot = vi.hoisted(() => ({ clearance: 0 }));
vi.mock("react-native", async () => {
  const React = await import("react");
  const keep = (props: any) => (el: any) => { if (el) el.__props = props; };
  const host = (name: string) => (props: any) => React.createElement("div", { "data-rn": name, ref: keep(props) }, props.children);
  /** React Native 0.86's ScrollView: it takes a touch for itself, stopping the glide, while a momentum it was told began has not ended (`_isAnimating`). */
  class ScrollView extends React.Component<any> {
    began = 0;
    ended = 0;
    componentDidMount() { win.view = this; }
    getScrollResponder = () => this;
    _handleMomentumScrollBegin = (e: any) => { this.began = Date.now(); this.props.onMomentumScrollBegin?.(e); };
    _handleMomentumScrollEnd = (e: any) => { this.ended = Date.now(); this.props.onMomentumScrollEnd?.(e); };
    takesTouch = () => Date.now() - this.ended < 16 || this.ended < this.began;
    render() { return React.createElement("div", { "data-rn": "ScrollView", ref: keep(this.props) }, this.props.children); }
  }
  /** The key VirtualizedSectionList gives a cell: the section's header, then its rows. */
  const cellKey = (p: any, at: number) => {
    const s = p.sections[0];
    return at === 0 ? `${s.key}:header` : `${s.key}:${p.keyExtractor(s.data[at - 1])}`;
  };
  const SectionList = (p: any) => {
    win.scroller = p;
    // The device's list: it scrolls where it is told, and it does not hold the place by itself.
    React.useImperativeHandle(p.ref, () => ({ getScrollResponder: () => ({ scrollTo: ({ y }: { y: number }) => { win.scrolls.push(y); win.at = y; } }) }));
    const mvcp = p.maintainVisibleContentPosition;
    win.held = mvcp ? cellKey(p, mvcp.minIndexForVisible) : "";
    const rows = p.sections.flatMap((s: any) => s.data).filter((r: any) => win.ids === null || win.ids.includes(p.keyExtractor(r)));
    const Cell = p.CellRendererComponent;
    // VirtualizedList hands the scroll view the hold one further on, past its own head cell.
    const scroll = p.renderScrollComponent({
      maintainVisibleContentPosition: mvcp && { ...mvcp, minIndexForVisible: mvcp.minIndexForVisible + 1 },
      onScroll: p.onScroll, onScrollBeginDrag: p.onScrollBeginDrag, onScrollEndDrag: p.onScrollEndDrag,
      onMomentumScrollBegin: p.onMomentumScrollBegin, onMomentumScrollEnd: p.onMomentumScrollEnd,
    });
    return React.cloneElement(scroll, {}, p.ListHeaderComponent, ...rows.map((r: any) =>
      React.createElement(Cell, { key: p.keyExtractor(r), item: r, onLayout: () => undefined, style: null },
        React.createElement("i", { "data-row": p.keyExtractor(r) }, p.renderItem({ item: r })))));
  };
  return {
    View: host("View"), Text: host("Text"), ScrollView, Pressable: host("Pressable"), SectionList,
    AppState: { addEventListener: () => ({ remove: () => undefined }), currentState: "active" },
    Platform: { OS: "android", select: (o: any) => o.android ?? o.default },
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
    StyleSheet: { absoluteFill: {}, create: (s: any) => s, hairlineWidth: 1 },
  };
});
vi.mock("../src/ui/Icon", () => ({ Icon: () => null }));
vi.mock("../src/ui/base", async () => {
  const React = await import("react");
  const box = (p: any) => React.createElement("div", null, p.children);
  // The card's tap and the answer verbs are pressable, so a test can open a card and answer it.
  const tap = (p: any) => React.createElement("div", { "data-tap": "", onClick: p.onPress, ref: (el: any) => { if (el) el.__props = p; } }, p.children);
  const button = (p: any) => React.createElement("div", { "data-button": p.label, onClick: p.onPress });
  const control = (p: any) => React.createElement("button", {
    "aria-label": p.accessibilityLabel, style: p.style, onClick: p.onPress,
  }, p.children);
  return { ViewHead: (p: any) => React.createElement("div", null, p.right, p.children), Badge: () => null, Empty: () => null, Tail: () => null, Waterline: () => null, Panel: box, Screen: box, Tap: control, TapRow: tap, Button: button,
    Txt: (p: any) => { st.txts.push(p); return null; }, Section: () => null, panelSurface: () => ({}), pullRefreshControl: () => undefined,
    useListInsets: () => ({ paddingLeft: 0, paddingRight: 0, paddingBottom: foot.clearance }) };
});
vi.mock("../src/theme", () => ({
  useTheme: () => ({ c: new Proxy({}, { get: () => "#000" }), radius: new Proxy({}, { get: () => 8 }), lift: () => ({}) }),
}));
const focus = vi.hoisted(() => ({ cb: null as null | (() => (() => void) | void), cleanup: undefined as undefined | (() => void) | void }));
vi.mock("expo-router", async () => {
  const React = await import("react");
  return {
    useIsFocused: () => true,
    useFocusEffect: (cb: () => (() => void) | void) => {
      focus.cb = cb;
      React.useEffect(() => {
        focus.cleanup = cb();
        return () => { if (typeof focus.cleanup === "function") focus.cleanup(); };
      }, [cb]);
    },
  };
});
const st = vi.hoisted(() => {
  const s = {
    items: [] as any[], marked: [] as string[], opened: [] as string[], actions: null as any,
    /* The header's Mark all read as drawn, its presses, the composer mounted, and each letter's forward ask. */
    markAll: null as any, pressed: [] as unknown[][], composer: null as any, asks: {} as Record<string, string>, fetched: [] as string[],
    reading: null as null | Promise<void>,
    kept: {} as Record<string, unknown>,
    /* The note on News and Receipts: the store's answer per pile (an Error is a refused read), each ask and each press. */
    piles: {} as Record<string, unknown>, pileAsks: [] as string[], pilePresses: [] as string[],
    pilePrefs: new Map<string, string>(),
    /* Every line the screens drew, with its role and tone. */
    txts: [] as any[],
  };
  // One object for the app's life, as the world's actions are: a new one per render re-runs the focus effect.
  s.actions = {
    markSeenThrough: (_p: string, ids: string[]) => { for (const id of ids) if (!s.marked.includes(id)) s.marked.push(id); },
    leaveFeed: () => undefined, markAllSeen: (...a: unknown[]) => { s.pressed.push(a); }, hydrateMessage: (id: string) => { s.opened.push(id); }, holdFiles: () => undefined, releaseFiles: () => undefined,
    forwardFetch: (id: string) => { s.fetched.push(id); return s.reading; },
    keptReply: (id: string) => s.kept[id] ?? { kind: "none" },
    pileUnscreened: async (pile: string) => {
      s.pileAsks.push(pile);
      const answer = s.piles[pile];
      if (answer instanceof Error) throw answer;
      return answer ?? null;
    },
    screenPileUnscreened: async (pile: string) => { s.pilePresses.push(pile); s.piles[pile] = { total: 0, atLeast: false }; return true; },
  };
  return s;
});
vi.mock("../src/net/connection", () => ({
  useConnection: () => ({ state: { k: "live", session: { ownerKey: "account-test" } } }),
}));
vi.mock("../src/state/servers-native", () => ({
  secureKV: () => ({
    get: async (key: string) => st.pilePrefs.get(key) ?? null,
    set: async (key: string, value: string) => { st.pilePrefs.set(key, value); },
  }),
}));
vi.mock("react-native-webview", () => ({ WebView: () => null }));
vi.mock("../src/ui/Sheet", async () => {
  const React = await import("react");
  return {
    Sheet: (p: any) => (p.open ? React.createElement("div", { "data-sheet": p.label }, p.children) : null),
    SheetRow: (p: any) => React.createElement("div", { "data-button": p.label, onClick: p.onPress }),
  };
});
vi.mock("../src/ui/Skeleton", () => ({ SkeletonList: () => null }));
vi.mock("../src/i18n/LocaleProvider", () => ({ useLocale: () => "en" }));
vi.mock("../src/ui/ErrorBoundary", () => ({ SurfaceBoundary: (p: { children: ReactNode }) => p.children }));

const { mount } = await import("./_rendered-dom");
const { act } = await import("react");
const { Copy, DECKS } = await import("../src/copy");

const ROW = 300, HEAD = 100, VIEW = 900, REACH = 3 * VIEW;
const letter = (id: string) => ({ id, from: { name: "L", address: "x@fake.test" }, subject: id, time: "08:00", unread: true, body: "", bodyState: "full" });
/** Newest first: `NW39` heads a stream of forty. */
const letters = (p: string, n: number) => Array.from({ length: n }, (_, i) => letter(`${p}${n - 1 - i}`));
const ids = (rows: { id: string }[]) => rows.map((m) => m.id);
const topOf = (id: string) => HEAD + st.items.findIndex((m) => m.id === id) * ROW;
/** Where the stream's last rows fill the screen. */
const endOf = (n: number) => HEAD + n * ROW - VIEW;

let screen: ReturnType<typeof mount> | null = null;
/** Every row on screen at a look the person drove: the finger moving, lifting, a fling landing. */
const onScreen = new Set<string>();

/** The window moves to `y`; every mounted cell lays out where its row stands now. */
const report = (name: string, y: number) =>
  act(() => { win.at = y; win.scroller[name]?.({ nativeEvent: { contentOffset: { x: 0, y }, layoutMeasurement: { width: 400, height: VIEW } } }); });
const look = (y: number) => { for (const m of st.items) if (topOf(m.id) < y + VIEW && topOf(m.id) + ROW > y) onScreen.add(m.id); };
/** The list scrolls itself to `y`: no finger on the screen. */
/** Time goes by on the device's clock. */
const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
/** The person drags from `from` to `to`, a report every `step`, `ms` apart. */
/** A hard fling: a short flick, then the glide's reports a frame apart, then the landing. */
/** A real fling from `from`: a flick, then a glide slowing by 0.998 a ms (iOS's normal rate) to below 0.05 dp/ms; where it lands. */
/** The letters whose first lines (140 px) stand on a screen at `y`. */
const resting = (y: number) => st.items.map((m) => m.id).filter((id) => topOf(id) >= y && topOf(id) + 140 <= y + VIEW).sort();
/** The stream goes behind (a tab switch). */
const leave = () => act(() => { if (typeof focus.cleanup === "function") focus.cleanup(); focus.cleanup = undefined; });
const arrive = (rows: any[]) => { st.items = [...rows, ...st.items]; };

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }); });
afterEach(() => {
  screen?.unmount(); screen = null; win.ids = null; vi.restoreAllMocks(); vi.useRealTimers();
  foot.clearance = 0;
  st.piles = {}; st.pileAsks = []; st.pilePresses = []; st.pilePrefs.clear();
});




/* The web's rule (#415): a letter turns read once its first lines rest on screen 0.7 s; a fling or a fast
   drive reads nothing it carries past, and a letter showing only its sender line at the foot stays unread. */
describe("phone News and Receipts read only what rests on screen", () => {













  it("the phone's words state the rest rule, English and German", () => {
    const says = { en: ["rests on screen", "quick scroll past leaves it unread"], de: ["auf dem Bildschirm stehen bleibt", "Vorbeiscrollen lässt ihn ungelesen"] };
    for (const locale of ["en", "de"] as const) {
      const deck = DECKS[locale];
      for (const line of [deck.streamSeenHint, deck.readsTail(3)]) expect(line).not.toMatch(/scrolling past[^.]*marks|Vorbeiscrollen markiert/i);
      expect(deck.streamSeenHint).toContain(says[locale][0]);
      expect(deck.readsTail(3)).toContain(says[locale][0]);
      expect(deck.readsTail(3)).toContain(says[locale][1]);
    }
  });

  /* The head's rule ran on from the meta ("Nothing new since you were here" / "an item turns read…"): it is
     its own sentence, capitalised and closed, on its own line in the hint role. */
});

/* Android ends no glide its next touch cancels: a fast fling toward the top with the list already there
   (the touch taken by the pull to refresh) leaves one begun for good, and the scroll view took every
   press as stopping it until a small scroll. */


/* ── THE NOTE ON NEWS AND RECEIPTS (owner report 2026-11-02) ─────────────────────────────────────
 * Letters in the pile from senders nobody let in: the store's number with its press at the top of
 * each stream, asked when the stream is shown. Nothing moves until the press; nothing is drawn at
 * zero, on a refused read, or from a door with no such read. */
