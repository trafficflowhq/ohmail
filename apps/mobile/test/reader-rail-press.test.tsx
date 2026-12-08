/** @vitest-environment jsdom */
/**
 * THE PHONE READER, rendered: a press on a rail square reaches that square, and a reader another
 * screen covers reads nothing. MessageReader runs under React DOM with React Native's primitives
 * drawn as divs; layout events are fired by hand. The scroll view clamps a scroll to the content
 * mounted and reports an offset only when it moved, as Android's does.
 *
 * The rail: React Native hit-tests later siblings first, each square's rect grown by its hit slop
 * (`Tap`'s default, `hitSlopFor(height)`, where none is passed). With that default the squares of a
 * long conversation overlapped by up to 7dp a side, so a press on one face reached the next square.
 *
 * The cover: on two panes (an unfolded foldable, an iPad) the pane reader stays mounted and laid out
 * under Search, Settings or another tab; a reply arriving then was read without being seen.
 */
import { createElement as h, act, type ReactNode } from "react";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ focused: true, pushed: [] as unknown[] }));
vi.mock("expo-router", () => ({ useIsFocused: () => nav.focused, router: { push: (to: unknown) => { nav.pushed.push(to); } } }));

const native = vi.hoisted(() => ({
  offset: 0,
  content: 0,
  view: 640,
  events: [] as (() => void)[],
  props: null as null | Record<string, any>,
  asked: [] as number[],
  /** A scroll asked is not reached while set: the view stays where it stands. */
  stuck: false,
  keyboardHeight: 0,
  bottomInset: 0,
  onKeyboardHide: null as (() => void) | null,
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  const keep = (props: any) => (el: any) => { if (el) el.__props = props; };
  const View = (props: any) => React.createElement("div", { "data-rn": "View", "data-test": props.testID, ref: keep(props) }, props.children);
  return {
    View,
    KeyboardAvoidingView: View,
    Keyboard: {
      metrics: () => native.keyboardHeight ? { height: native.keyboardHeight } : undefined,
      addListener: (name: string, fn: () => void) => {
        if (name === "keyboardDidHide") native.onKeyboardHide = fn;
        return { remove: () => { if (native.onKeyboardHide === fn) native.onKeyboardHide = null; } };
      },
    },
    Text: (props: any) => React.createElement("span", null, props.children),
    ScrollView: (props: any) => React.createElement("div", { "data-rn": "RailScroll", ref: keep(props) }, props.children),
    Animated: {
      View: (props: any) => React.createElement("div", { "data-rn": "Animated" }, props.children),
      Value: class { constructor(_v: number) {} setValue() {} },
      timing: () => ({ start: () => undefined }),
    },
    AppState: { addEventListener: () => ({ remove: () => undefined }), currentState: "active" },
    Easing: { bezier: () => (x: number) => x },
    Linking: { openURL: async () => undefined },
    Platform: { OS: "android", select: (o: any) => o.android ?? o.default },
    StyleSheet: { absoluteFill: {}, create: (s: any) => s, hairlineWidth: 1 },
    useWindowDimensions: () => ({ width: 400, height: 800 }),
    ActivityIndicator: () => null,
  };
});

vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: native.bottomInset }) }));
vi.mock("../src/ui/base", async () => {
  const React = await import("react");
  const keep = (props: any) => (el: any) => { if (el) el.__props = props; };
  /** The reader's scroll view, as Android's: clamped against the mounted content, an event only on a move. */
  const Scroller = (p: any) => {
    const { scrollRef, children } = p;
    native.props = p;
    /* As Android's: a new view applies its starting contentOffset once, clamped, and reports it when it moved. */
    const first = React.useRef(true);
    if (first.current) {
      first.current = false;
      const y0 = Math.max(0, Math.min(p.contentOffset?.y ?? 0, Math.max(0, native.content - native.view)));
      native.offset = y0;
      if (y0 !== 0) native.events.push(() => native.props?.onScroll?.({ nativeEvent: { contentOffset: { x: 0, y: y0 } } }));
    }
    const handle = {
      scrollTo: ({ y }: { y: number }) => {
        native.asked.push(y);
        if (native.stuck) return;
        const max = Math.max(0, native.content - native.view);
        const next = Math.max(0, Math.min(y, max));
        if (next !== native.offset) {
          native.offset = next;
          native.events.push(() => native.props?.onScroll?.({ nativeEvent: { contentOffset: { x: 0, y: next } } }));
        }
      },
    };
    if (typeof scrollRef === "function") scrollRef(handle);
    else if (scrollRef) scrollRef.current = handle;
    return React.createElement("div", { "data-rn": "ScrollView", ref: keep(p) }, children);
  };
  return {
    Button: (p: any) => React.createElement("button", null, p.label),
    Chip: () => null,
    TagChip: () => null,
    Panel: (p: any) => React.createElement("div", { "data-rn": "Panel", ref: keep(p) }, p.children),
    Screen: (p: any) => React.createElement("div", { "data-rn": "Screen" }, p.children),
    Scroller,
    Tap: (p: any) => React.createElement("div", { "data-rn": "Tap", "data-test": p.testID, ref: keep(p) }, p.children),
    Txt: (p: any) => React.createElement("span", null, p.children),
    useListInsets: () => ({ paddingLeft: 0, paddingRight: 0, paddingBottom: 100 }),
  };
});

vi.mock("../src/theme", () => ({
  useTheme: () => ({
    mail: world.paper,
    c: new Proxy({}, { get: () => "#000" }),
    type: { readerBody: { lineHeight: 29 }, streamBody: { lineHeight: 25 } },
    radius: new Proxy({}, { get: () => 10 }),
    layout: { proseMax: 600 },
    reduceMotion: true,
    lift: () => ({}),
  }),
}));

const world = vi.hoisted(() => ({
  paper: false,
  mail: null as any,
  otherMail: new Map<string, { id: string }>(),
  glanced: [] as string[][],
  files: [] as string[],
}));
const refused = vi.hoisted(() => ({ rows: [] as import("../src/state/live").AbandonedMutation[] }));
vi.mock("../src/state/world", () => ({
  useLiveSession: () => null,
  useBodyStamp: () => 0,
  useFilesStamp: () => 0,
  useWorldToast: () => ({ say: () => undefined }),
  useWorld: () => ({
    abandoned: refused.rows,
    worldKey: 1,
    message: (id: string) => (world.mail?.id === id ? world.mail : world.otherMail.get(id)),
    actions: {
      openMessage: () => undefined,
      keptReply: () => ({ kind: "none" }),
      releaseAttachments: () => undefined,
      leaveMessage: () => undefined,
      hydrateMessage: () => undefined,
      hydrateHeld: () => undefined,
      markSeen: () => undefined,
      markGlanced: (ids: string[]) => { world.glanced.push([...ids]); },
      holdFiles: (ids: string[]) => { world.files.push(`hold ${ids}`); },
      releaseFiles: (ids: string[]) => { world.files.push(`release ${ids}`); },
    },
  }),
}));
vi.mock("../src/state/live", () => ({ JUNK_REFILL_BOUND_MS: 10_000, readerZone: () => "UTC" }));
vi.mock("../src/ui/body-note", () => ({ invitationNote: () => null, junkLeaving: () => false, withheldNote: () => "" }));
vi.mock("../src/ui/attachment-fault-note", () => ({ attachmentFaultNote: () => "" }));
vi.mock("../src/mail/frame-nav", () => ({ openConfirmedLink: () => undefined }));
vi.mock("../src/engine/ui-marks", () => ({ beginMark: () => undefined, endMark: () => undefined }));
vi.mock("../src/mail/open-attachment-native", () => ({ shareAttachmentBytes: async () => true }));
vi.mock("../src/ui/chrome", async () => {
  const React = await import("react");
  /* The bar over the reader: its heading drawn as the words it is handed. */
  const DetailBar = (p: { heading?: string }) =>
    React.createElement("div", { "data-bar": "" }, p.heading ? React.createElement("span", null, p.heading) : null);
  return { DetailBar, PaneTop: () => null };
});
vi.mock("../src/ui/Icon", () => ({ Icon: () => null }));
vi.mock("../src/ui/BodyPages", async () => {
  const React = await import("react");
  return { BodyPages: (p: any) => React.createElement("div", { "data-rn": "BodyPages", "data-text": p.text }) };
});
vi.mock("../src/ui/HistoryFold", async () => {
  const React = await import("react");
  return { HistoryFold: (p: any) => React.createElement(React.Fragment, null, p.children, p.end), HistoryRow: () => null };
});
vi.mock("../src/ui/EventCard", () => ({ EventCards: () => null }));
vi.mock("../src/ui/MailBodyFrame", () => ({ MailBodyFrame: () => null }));
vi.mock("../src/ui/AttachmentPreview", () => ({ AttachmentPreview: () => null }));
vi.mock("../src/ui/FadeOut", () => ({ FadeOut: () => null }));
const verbs = vi.hoisted(() => ({
  mode: "compact" as "compact" | "bar" | "rail",
  targets: null as { forward: string; reply: string | null } | null,
  forwardInline: null as (() => void) | null,
  filingScope: undefined as boolean | undefined,
  inlineFilingScope: undefined as boolean | undefined,
}));
vi.mock("../src/ui/MessageActions", () => ({
  MessageActions: ({ m, replyTo, onInlineReply, exactFiling }: {
    exactFiling?: boolean;
    m: { id: string }; replyTo?: { id: string } | null;
    onInlineReply?: (m: { id: string }, open: { compose: "forward"; confirmed: boolean }) => void;
  }) => {
    verbs.filingScope = exactFiling;
    verbs.targets = { forward: m.id, reply: replyTo === undefined ? m.id : replyTo?.id ?? null };
    verbs.forwardInline = onInlineReply ? () => onInlineReply(m, { compose: "forward", confirmed: true }) : null;
    return null;
  },
  ComposeSheet: ({ m, mode, forwardConfirmed, messageActions }: { messageActions?: { exactFiling?: boolean }; m: { subject: string; from: { name: string } }; mode: string; forwardConfirmed?: boolean }) => {
    verbs.inlineFilingScope = messageActions?.exactFiling;
    return h("div", { "data-compose": "", "data-from": m.from.name, "data-subject": m.subject, "data-mode": mode,
      "data-forward-confirmed": forwardConfirmed ? "yes" : "no" });
  },
  useReaderVerbMode: () => verbs.mode,
}));
vi.mock("../src/ui/posture", () => ({ usePosture: () => ({}) }));
vi.mock("../src/ui/reader-verbs", () => ({ readerVerbMode: () => "compact" }));
vi.mock("../src/ui/scaffold/plan", () => ({ scaffoldPlan: () => ({}) }));
vi.mock("../src/ui/Sheet", () => ({ Sheet: () => null, SheetRow: () => null }));
vi.mock("../src/ui/bottom-chrome", () => ({ useBottomChromeExtent: () => 0 }));

const require_ = createRequire(join(__dirname, "../../webapp/package.json"));
const client = require_("react-dom/client") as { createRoot(el: Element): { render(n: ReactNode): void; unmount(): void } };

const { MessageReader } = await import("../src/ui/MessageReader");
const { Copy } = await import("../src/copy");
const { VISIT_HANDOFF_MS, endIdleVisit, resetVisitsForTests } = await import("../src/ui/visit-records");
const { hitSlopFor } = await import("../src/theme/tokens");
const { RAIL_MORE, RAIL_PITCH, RAIL_TOP } = await import("../src/ui/reader-marks");
const { MARK_RING } = await import("../src/ui/MarkSquare");
const { threadWalk } = await import("@ohmail/client-engine");
const place = await import("../src/state/thread-place");
const { forgetPaneScroll } = await import("../src/ui/pane-memory");
const { noteReplySend } = await import("../src/ui/sent-reveal");

type El = HTMLElement & { __props?: Record<string, any> };
const src = (el: El) => String(el.__props?.onLayout ?? "");
const all = (root: Element): El[] => [...root.querySelectorAll<El>("[data-rn]")];
const lay = (el: El | undefined, layout: { y: number; height: number; width?: number }) => {
  if (!el) throw new Error("no such view");
  act(() => { el.__props!.onLayout({ nativeEvent: { layout: { x: 0, width: 360, ...layout } } }); });
};
const flushNative = () => act(() => { for (const run of native.events.splice(0)) run(); });
const pass = (ms: number) => { for (let i = 0; i < ms; i += 16) act(() => { vi.advanceTimersByTime(16); }); };

function views(root: Element) {
  const els = all(root);
  const by = (needle: string) => els.find((el) => src(el).includes(needle));
  const panels = els.filter((el) => el.getAttribute("data-rn") === "Panel");
  const member = (id: string) => {
    const p = panels.find((el) => el.querySelector(`[data-text="body of ${id}"]`));
    if (!p) throw new Error(`no panel ${id}`);
    const inner = all(p);
    return {
      panel: p,
      header: inner.find((el) => src(el).includes("panelHeader")),
      body: inner.find((el) => src(el).includes("panelBody")),
      end: inner.find((el) => src(el).includes("panelEnd")),
    };
  };
  return {
    scroll: els.find((el) => el.getAttribute("data-rn") === "ScrollView")!,
    padded: by('offset("padded"'),
    above: by('offset("above"'),
    below: by('offset("below"'),
    opened: by('offset("opened"'),
    from: by("openedFrom("),
    obody: by("openedBody("),
    oend: by("openedEnd("),
    member,
  };
}

const memberOf = (id: string, sender: string) =>
  ({ id, subject: "Q3 plan", time: "09:00", body: `body of ${id}`, seen: false, ready: true as const, sender });
const mailOf = (id: string, earlier: (ReturnType<typeof memberOf> & { later?: boolean; mine?: true })[]) => ({
  id, unread: true, ownMail: false, from: { name: "Ben", address: "ben@fake.test" }, subject: "Q3 plan", time: "10:00",
  body: `body of ${id}`, bodyState: "full", html: null, place: "ohbox", earlier,
});

let root: { render(n: ReactNode): void; unmount(): void } | null = null;
let host: HTMLElement | null = null;
beforeEach(() => {
  refused.rows = [];
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "Date"] });
  native.offset = 0; native.content = 0; native.view = 640; native.events = []; native.asked = []; native.stuck = false;
  native.keyboardHeight = 0;
  native.bottomInset = 0;
  native.onKeyboardHide = null;
  verbs.mode = "compact";
  world.paper = false;
  verbs.targets = null;
  world.otherMail.clear();
  world.glanced = [];
  world.files = [];
  nav.focused = true;
  nav.pushed = [];
  resetVisitsForTests();
  place.resetThreadPlaceForTests();
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  vi.useRealTimers();
});
const mountReader = (id: string, selectMember = false, runReply?: React.ComponentProps<typeof MessageReader>["runReply"], wholeThread = false) => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = client.createRoot(host);
  act(() => root!.render(h(MessageReader, { id, selectMember, runReply, wholeThread })));
  return host;
};

it.each(["Search", "Ohbox"])("keeps conversation filing in the reader and inline menu from %s", (place) => {
  world.paper = true;
  world.mail = mailOf("opened", [memberOf("earlier", "Lena")]);
  mountReader("opened", false, undefined, place === "Ohbox");
  expect.soft(verbs.filingScope).not.toBe(true);
  act(() => verbs.forwardInline!());
  expect(verbs.inlineFilingScope).not.toBe(true);
});

it("shows known delivery below the reader title and before the letter", () => {
  world.paper = true;
  const label = "Customer enquiries";
  world.mail = { ...mailOf("opened", []), mailboxLabel: label };
  const reader = mountReader("opened");
  const chip = all(reader).find((node) => node.__props?.accessibilityLabel === Copy.deliveredTo(label))!;
  expect(chip?.textContent).toBe(Copy.deliveredTo(label));
  const subject = [...reader.querySelectorAll("span")].find((node) => node.textContent === "Q3 plan")!;
  const body = reader.querySelector('[data-text="body of opened"]')!;
  expect(subject.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(chip.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("on the phone the subject stands in the bar beside the way back, not over the letter", () => {
  world.paper = true;
  world.mail = mailOf("opened", []);
  const reader = mountReader("opened");
  const subjects = [...reader.querySelectorAll("span")].filter((node) => node.textContent === "Q3 plan");
  expect(subjects).toHaveLength(1);
  expect(subjects[0]!.closest("[data-bar]")).not.toBeNull();
});

describe("the reader's reply and forward targets", () => {
  beforeEach(() => {
    world.mail = mailOf("opened", [
      { ...memberOf("incoming", "Lee"), later: true },
      { ...memberOf("sent", "Me"), later: true, mine: true },
    ]);
    world.otherMail.set("incoming", { id: "incoming" });
    world.otherMail.set("sent", { id: "sent" });
  });

  it("an explicitly selected letter is offered to both actions", () => {
    mountReader("opened", true);
    expect(verbs.targets).toEqual({ forward: "opened", reply: "opened" });
  });

  it("opening the conversation replies to the latest incoming letter and keeps the viewed forward target", () => {
    mountReader("opened");
    expect(verbs.targets).toEqual({ forward: "opened", reply: "incoming" });
  });

  it("uses the open letter when the newer target is unavailable", () => {
    world.otherMail.delete("incoming");
    mountReader("opened");
    expect(verbs.targets).toEqual({ forward: "opened", reply: "opened" });
  });

  it("opening your own letter still offers Reply to that letter", () => {
    world.mail = { ...mailOf("opened", []), ownMail: true };
    mountReader("opened");
    expect(verbs.targets).toEqual({ forward: "opened", reply: "opened" });
  });
});

it("passes the reply's audience and subject from the reader to its composer", () => {
  world.paper = true;
  world.mail = mailOf("opened", []);
  const el = mountReader("opened", false, { at: "opened", step: 1, total: 1, skip: () => undefined, exit: () => undefined });
  const editor = el.querySelector("[data-compose]");
  expect(editor).not.toBeNull();
  expect(editor!.getAttribute("data-from")).toBe("Ben");
  expect(editor!.getAttribute("data-subject")).toBe("Q3 plan");
});

it("keeps the thread's scrolling surface above the docked reply", () => {
  world.paper = true;
  world.mail = mailOf("opened", [memberOf("older", "Alex")]);
  const el = mountReader("opened", false, { at: "opened", step: 1, total: 1, skip: () => undefined, exit: () => undefined });
  const editor = el.querySelector("[data-compose]")!;
  const history = el.querySelector('[data-rn="ScrollView"]')!;
  expect(history.textContent).toContain("Alex");
  expect(history.contains(editor)).toBe(false);
  expect(history.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("keeps the conversation above a confirmed inline forward of the viewed message", () => {
  world.paper = true;
  world.mail = mailOf("opened", [memberOf("older", "Alex")]);
  const el = mountReader("opened");
  act(() => verbs.forwardInline!());
  const editor = el.querySelector('[data-mode="forward"]')!;
  const history = el.querySelector('[data-rn="ScrollView"]')!;
  expect(editor.getAttribute("data-forward-confirmed")).toBe("yes");
  expect(editor.getAttribute("data-from")).toBe("Ben");
  expect(history.textContent).toContain("Alex");
  expect(history.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it.each(["reply", "forward"] as const)("docks the %s above Android's keyboard and its navigation bar", (mode) => {
  world.paper = true;
  world.mail = mailOf("opened", []);
  // The stock IME covers the last 331 dp of this window. React Native reports
  // 283 dp of typing surface and the three-button navigation inset is 48 dp.
  native.keyboardHeight = 283;
  native.bottomInset = 48;
  const run = { at: "opened", step: 1, total: 1, skip: () => undefined, exit: () => undefined };
  const el = mountReader("opened", false, mode === "reply" ? run : undefined);
  if (mode === "forward") act(() => verbs.forwardInline!());
  const composer = el.querySelector<El>(`[data-mode="${mode}"]`)!;
  const dockRoom = composer.parentElement?.parentElement as El;
  expect(dockRoom.__props?.style?.paddingBottom).toBe(331);
  act(() => native.onKeyboardHide!());
  expect(dockRoom.__props?.style?.paddingBottom).toBe(0);
});

type Slop = { top: number; bottom: number; left: number; right: number };
/** The rail's "+N" at one edge: the squares it hides there (0 where it shows none). */
const rail = (root: Element, side: "old" | "new"): number => {
  const el = root.querySelector(`[data-test="more-${side}"]`);
  return el ? Number((el.textContent ?? "").replace(/^\+/, "")) : 0;
};
const slopOf = (p: Record<string, any>): Slop => {
  const s = p.hitSlop ?? hitSlopFor(Number(p.style?.height ?? 0)); // the real Tap's default
  return typeof s === "number" ? { top: s, bottom: s, left: s, right: s } : { top: s.top ?? 0, bottom: s.bottom ?? 0, left: s.left ?? 0, right: s.right ?? 0 };
};

/** The reader of `n` 180dp members laid out, its rail `room` high. */
const layOut = (el: HTMLElement, n: number, room: number): void => {
  lay(all(el).find((x) => String(x.__props?.accessibilityRole) === "toolbar"), { y: 0, height: room });
  const v = views(el);
  lay(v.padded, { y: 0, height: 200 * n });
  lay(v.above, { y: 18, height: 200 * (n - 1) });
  for (let i = 0; i < n - 1; i++) lay(v.member(`p${i + 1}`).panel, { y: 200 * i, height: 180 });
  lay(v.opened, { y: 18 + 200 * (n - 1) + 34, height: 180 });
  native.content = 18 + 200 * (n - 1) + 34 + 180 + 40;
  lay(v.scroll, { y: 0, height: native.view });
  act(() => { native.props!.onContentSizeChange?.(360, native.content); });
};

it.each(["ohbox", "reads"])("an older link lands on the last letter and square from %s", (place) => {
  world.mail = {
    ...mailOf("start", [
      { ...memberOf("middle", "Ada"), later: true },
      { ...memberOf("last", "Ben"), later: true },
    ]),
    place,
  };
  forgetPaneScroll("msg:start");
  native.view = 300;
  native.content = 700;
  const el = mountReader("start");
  const v = views(el);
  lay(v.padded, { y: 0, height: 700 });
  lay(v.opened, { y: 18, height: 200 });
  lay(v.below, { y: 252, height: 400 });
  lay(v.member("middle").panel, { y: 0, height: 200 });
  lay(v.member("last").panel, { y: 210, height: 200 });
  lay(v.scroll, { y: 0, height: native.view });
  act(() => { native.props!.onContentSizeChange?.(360, native.content); });
  flushNative();
  act(() => vi.advanceTimersByTime(100));

  const bodies = [...v.padded!.querySelectorAll('[data-text^="body of "]')];
  expect(bodies.map((body) => body.getAttribute("data-text"))).toEqual([
    "body of start", "body of middle", "body of last",
  ]);
  expect(native.offset).toBe(400);
  const ringed = all(el).filter((x) => x.__props?.accessibilityState?.selected === true);
  expect(ringed.map((x) => x.getAttribute("data-test"))).toEqual(["rail-last"]);
});

describe("a press on a rail square reaches that square", () => {
  for (const [n, room] of [[2, 580], [30, 580], [40, 600], [30, 700]] as const) {
    it(`${n} messages on a ${room}dp rail${n * RAIL_PITCH > room - RAIL_TOP ? " (a window)" : ""}: each face, and the jump to its message`, () => {
      const members = Array.from({ length: n - 1 }, (_, i) => ({ ...memberOf(`p${i + 1}`, "Ada"), later: false }));
      world.mail = mailOf(`p${n}`, members);
      const el = mountReader(`p${n}`);
      layOut(el, n, room);

      const taps = all(el).filter((x) => (x.getAttribute("data-test") ?? "").startsWith("rail-"));
      expect(taps.map((x) => x.getAttribute("data-test"))).toEqual([...members.map((m) => `rail-${m.id}`), `rail-p${n}`]);
      const pitches = taps.map((x) => Number(x.__props!.style.height));
      const old = rail(el, "old");
      const tops = pitches.map((_, i) => RAIL_TOP + (old > 0 ? RAIL_MORE : 0) + pitches.slice(0, i).reduce((a, b) => a + b, 0));
      const shown = pitches.map((p, i) => (p > 0 ? i : -1)).filter((i) => i >= 0);
      expect(old + shown.length + rail(el, "new"), "the counts and the squares say every message").toBe(n);
      expect(tops.at(-1)! + pitches.at(-1)! + (rail(el, "new") > 0 ? RAIL_MORE : 0), "the rail fits its room").toBeLessThanOrEqual(room);
      expect(pitches[n - 1], "the opened (ringed) one whole").toBe(RAIL_PITCH);
      // Later siblings first; the first rect grown by its slop that holds the point wins.
      const hit = (y: number): number => {
        for (let i = taps.length - 1; i >= 0; i--) {
          const s = slopOf(taps[i]!.__props!);
          if (pitches[i]! > 0 && y >= tops[i]! - s.top && y < tops[i]! + pitches[i]! + s.bottom) return i;
        }
        return -1;
      };
      const wrong: string[] = [];
      for (const i of shown) {
        for (const at of [0.25, 0.5, 0.75]) {
          const got = hit(tops[i]! + at * pitches[i]!);
          if (got !== i) wrong.push(`square ${i} at ${at}: ${got}`);
        }
      }
      expect(wrong, "a press on a square's face reaches another square").toEqual([]);

      const topOf = (i: number): number => (i < n - 1 ? 18 + 200 * i : 18 + 200 * (n - 1) + 34);
      const walk = threadWalk({
        tops: Array.from({ length: n }, (_, i) => topOf(i)), max: Math.max(0, native.content - native.view), view: native.view, opened: n - 1,
      });
      for (const i of new Set([0, Math.floor(n / 2), n - 1])) {
        act(() => { taps[i]!.__props!.onPress(); });
        expect(native.asked.at(-1), `square ${i} brings its message's top to the reading line`).toBe(walk.scrollFor(i));
      }
    });
  }

  it("a rail longer than the reader follows the ring: the window centres on a pressed square, both edges counted and tapered", () => {
    const n = 40;
    const members = Array.from({ length: n - 1 }, (_, i) => ({ ...memberOf(`p${i + 1}`, "Ada"), later: false }));
    world.mail = mailOf(`p${n}`, members);
    const el = mountReader(`p${n}`);
    layOut(el, n, 600);
    const pitches = (): number[] => all(el).filter((x) => (x.getAttribute("data-test") ?? "").startsWith("rail-")).map((x) => Number(x.__props!.style.height));
    expect([rail(el, "old") > 0, rail(el, "new"), pitches().at(-1)], "opened on its newest: the end, the older counted").toEqual([true, 0, RAIL_PITCH]);
    act(() => { all(el).find((x) => x.getAttribute("data-test") === "rail-p20")!.__props!.onPress(); });
    for (let i = 0; i < 300; i += 16) { flushNative(); act(() => { vi.advanceTimersByTime(16); }); }
    const p = pitches();
    const shown = p.map((x, i) => (x > 0 ? i : -1)).filter((i) => i >= 0);
    expect(p[19], "the pressed square whole").toBe(RAIL_PITCH);
    expect([rail(el, "old"), rail(el, "new")], "+N each side, exactly what it hides").toEqual([shown[0], n - 1 - shown.at(-1)!]);
    expect(p.slice(shown[0], shown[0]! + 3), "the taper from the old edge in").toEqual([11, 17, 23]);
    expect(p.slice(shown.at(-1)! - 2, shown.at(-1)! + 1), "and to the new edge").toEqual([23, 17, 11]);
    expect(Math.abs(19 - (shown[0]! + shown.at(-1)!) / 2), "centred on it").toBeLessThanOrEqual(1);
  });

  it("one ring, at the ringed square's rest place: a step mid-conversation leaves it standing", () => {
    const n = 40;
    world.mail = mailOf(`p${n}`, Array.from({ length: n - 1 }, (_, i) => ({ ...memberOf(`p${i + 1}`, "Ada"), later: false })));
    const el = mountReader(`p${n}`);
    layOut(el, n, 600);
    const taps = () => all(el).filter((x) => (x.getAttribute("data-test") ?? "").startsWith("rail-p"));
    const ring = () => all(el).find((x) => x.getAttribute("data-test") === "ring-rail")?.__props?.style;
    const rest = (i: number): number => {
      const p = taps().map((x) => Number(x.__props!.style.height));
      return RAIL_TOP + (rail(el, "old") > 0 ? RAIL_MORE : 0) + p.slice(0, i).reduce((a, b) => a + b, 0) + p[i]! / 2 - MARK_RING / 2;
    };
    const press = (id: string) => {
      act(() => { all(el).find((x) => x.getAttribute("data-test") === `rail-${id}`)!.__props!.onPress(); });
      for (let i = 0; i < 300; i += 16) { flushNative(); act(() => { vi.advanceTimersByTime(16); }); }
    };
    for (let i = 0; i < 300; i += 16) { flushNative(); act(() => { vi.advanceTimersByTime(16); }); }
    const ringed = taps().findIndex((x) => x.__props!.accessibilityState?.selected === true);
    expect([ringed >= 0, ring()?.top], "the ring on the ringed square").toEqual([true, rest(ringed)]);
    press("p20");
    const mid = ring()!.top;
    expect(mid, "on the pressed square").toBe(rest(19));
    press("p21");
    expect(ring()!.top, "a step mid-conversation: the squares move, the ring stands").toBe(mid);
    expect(ring()!.top).toBe(rest(20));
    expect(taps().map((x) => x.querySelector<El>("[data-rn='View']")!.__props!.style.borderWidth ?? 0), "no square wears a ring of its own")
      .toEqual(Array(n).fill(0));
  });

  it("a three-digit +N is never cut to the rail's width: it runs on beside it", () => {
    const n = 140;
    world.mail = mailOf(`p${n}`, Array.from({ length: n - 1 }, (_, i) => ({ ...memberOf(`p${i + 1}`, "Ada"), later: false })));
    const el = mountReader(`p${n}`);
    layOut(el, n, 600);
    expect(rail(el, "old"), "the older squares counted").toBeGreaterThanOrEqual(100);
    const more = all(el).find((x) => x.getAttribute("data-test") === "more-old")!;
    const box = more.querySelector<El>("[data-rn='View']")!.__props!.style;
    expect([more.__props!.style.flexDirection, box.position, box.left, box.minWidth, box.width],
      "a box as wide as the count, from the rail's start, at least the rail wide").toEqual(["row", "absolute", 0, 22, undefined]);
    const clips: string[] = [];
    for (let e: El | null = more; e && String(e.__props?.accessibilityRole) !== "toolbar"; e = e.parentElement as El | null)
      if (e.__props?.style?.overflow === "hidden") clips.push(e.getAttribute("data-test") ?? e.getAttribute("data-rn") ?? "?");
    expect(clips, "nothing between the count and the rail cuts it").toEqual([]);
  });
});

describe("a reader another screen covers reads nothing", () => {
  /** A conversation of two, on screen and read; then a reply arrives and lays out in view. */
  const arrive = (focused: boolean): HTMLElement => {
    world.mail = mailOf("p2", [memberOf("p1", "Ada")]);
    const el = mountReader("p2");
    const v = views(el);
    native.content = 18 + 118 + 34 + 180 + 34 + 118 + 100;
    lay(v.scroll, { y: 0, height: 640 });
    lay(v.padded, { y: 0, height: 500 });
    lay(v.above, { y: 18, height: 118 });
    const p1 = v.member("p1");
    lay(p1.panel, { y: 0, height: 118 });
    lay(p1.header, { y: 18, height: 22 });
    lay(p1.body, { y: 50, height: 0 });
    lay(p1.end, { y: 100, height: 0 });
    lay(v.opened, { y: 18 + 118 + 34, height: 180 });
    lay(v.from, { y: 0, height: 20 });
    lay(v.obody, { y: 120, height: 0 });
    lay(v.oend, { y: 180, height: 0 });
    act(() => { native.props!.onContentSizeChange?.(360, native.content); });
    flushNative();
    pass(3000);
    flushNative();
    expect(world.glanced.flat(), "what is on screen reads").toEqual(expect.arrayContaining(["p1", "p2"]));
    nav.focused = focused;
    world.mail = mailOf("p2", [memberOf("p1", "Ada"), { ...memberOf("p3", "Cleo"), later: true }]);
    act(() => root!.render(h(MessageReader, { id: "p2" })));
    lay(views(el).below, { y: 18 + 118 + 34 + 180 + 34, height: 118 });
    const p3 = views(el).member("p3");
    lay(p3.panel, { y: 0, height: 118 });
    lay(p3.header, { y: 18, height: 22 });
    lay(p3.body, { y: 50, height: 0 });
    lay(p3.end, { y: 100, height: 0 });
    return el;
  };

  it("a reply laid out while another screen stands over the reader stays unread; shown again, it reads after one dwell", () => {
    arrive(false);
    pass(3000);
    flushNative();
    expect(world.glanced.flat(), "a reply laid out under another screen was read, never seen").not.toContain("p3");
    nav.focused = true;
    act(() => root!.render(h(MessageReader, { id: "p2" })));
    pass(1000);
    flushNative();
    expect(world.glanced.flat(), "shown again, its top on screen for the dwell").toContain("p3");
  });

  it("control: the same reply with the reader in front reads after one dwell", () => {
    arrive(true);
    pass(1000);
    flushNative();
    expect(world.glanced.flat()).toContain("p3");
  });
});

describe("a member whose html holds no words draws its files", () => {
  it("the reader asks its list, its end stands below its files, and its files on screen read nothing", () => {
    const bare = {
      ...memberOf("p1", "Ada"), body: "", html: '<img src="cid:p1">', wordless: true as const, ready: undefined,
      attachments: [{ id: "a1", filename: "p.png", size: "8 B", sizeBytes: 8, inline: true, mime: "image/png", state: "idle" as const }],
    };
    world.mail = mailOf("p3", [bare as unknown as ReturnType<typeof memberOf>, memberOf("p2", "Ben")]);
    const el = mountReader("p3");
    expect(world.files, "only the word-less member's list is asked").toEqual(["hold p1"]);
    const panel = all(el).filter((x) => x.getAttribute("data-rn") === "Panel")[0]!;
    const inner = all(panel);
    const tile = inner.find((x) => String(x.__props?.accessibilityLabel ?? "").includes("p.png"))!;
    const end = inner.find((x) => src(x).includes("panelEnd"))!;
    expect(tile.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING, "its end below its files").toBeTruthy();

    const v = views(el);
    native.content = 18 + 150 + 34 + 118 + 34 + 180 + 100;
    lay(v.scroll, { y: 0, height: 640 });
    lay(v.padded, { y: 0, height: 640 });
    lay(v.above, { y: 18, height: 270 });
    lay(panel, { y: 0, height: 150 });
    lay(inner.find((x) => src(x).includes("panelHeader")), { y: 18, height: 22 });
    lay(inner.find((x) => src(x).includes("panelBody")), { y: 50, height: 0 });
    lay(end, { y: 120, height: 0 });
    const p2 = v.member("p2");
    lay(p2.panel, { y: 152, height: 118 });
    lay(p2.header, { y: 18, height: 22 });
    lay(p2.body, { y: 50, height: 0 });
    lay(p2.end, { y: 100, height: 0 });
    lay(v.opened, { y: 18 + 270 + 34, height: 180 });
    lay(v.from, { y: 0, height: 20 });
    lay(v.obody, { y: 120, height: 0 });
    lay(v.oend, { y: 180, height: 0 });
    act(() => { native.props!.onContentSizeChange?.(360, native.content); });
    flushNative();
    expect(world.glanced.flat(), "nothing at the open").toEqual([]);
    pass(3000);
    flushNative();
    expect(world.glanced.flat(), "CONTROL: its neighbour read").toContain("p2");
    expect(world.glanced.flat(), "its files are not its body: only its open reads it").not.toContain("p1");
    act(() => root!.unmount());
    root = null;
    expect(world.files).toEqual(["hold p1", "release p1"]);
  });
});

describe("a member the phone cannot draw as words", () => {
  it("says so in its card, stays unread on screen, and a press on its card or its square opens it alone", () => {
    const page = { ...memberOf("p1", "Ada"), body: "", html: '<img src="https://pictures.fake.test/a.png">', wordless: true as const, ready: undefined };
    world.mail = mailOf("p3", [page as unknown as ReturnType<typeof memberOf>, memberOf("p2", "Ben")]);
    const el = mountReader("p3");
    const panel = all(el).filter((x) => x.getAttribute("data-rn") === "Panel")[0]!;
    expect(panel.textContent, "its card says what to do").toContain(Copy.readerMemberAsPage);
    const inner = all(panel);
    const v = views(el);
    native.content = 18 + 150 + 34 + 118 + 34 + 180 + 100;
    lay(v.scroll, { y: 0, height: 640 });
    lay(v.padded, { y: 0, height: 640 });
    lay(v.above, { y: 18, height: 270 });
    lay(panel, { y: 0, height: 150 });
    lay(inner.find((x) => src(x).includes("panelHeader")), { y: 18, height: 22 });
    lay(inner.find((x) => src(x).includes("panelBody")), { y: 50, height: 0 });
    lay(inner.find((x) => src(x).includes("panelEnd")), { y: 120, height: 0 });
    const p2 = v.member("p2");
    lay(p2.panel, { y: 152, height: 118 });
    lay(p2.header, { y: 18, height: 22 });
    lay(p2.body, { y: 50, height: 0 });
    lay(p2.end, { y: 100, height: 0 });
    lay(v.opened, { y: 18 + 270 + 34, height: 180 });
    lay(v.from, { y: 0, height: 20 });
    lay(v.obody, { y: 120, height: 0 });
    lay(v.oend, { y: 180, height: 0 });
    act(() => { native.props!.onContentSizeChange?.(360, native.content); });
    flushNative();
    pass(3000);
    flushNative();
    expect(world.glanced.flat(), "CONTROL: its neighbour read").toContain("p2");
    expect(world.glanced.flat(), "on screen as a card, never read").not.toContain("p1");
    expect(nav.pushed, "nothing opened yet").toEqual([]);
    act(() => { panel.__props!.onPress(); });
    const member = { pathname: "/message/[id]", params: { id: "p1", member: "1" } };
    expect(nav.pushed, "a press on its card opens it alone").toEqual([member]);
    const square = el.querySelector<El>('[data-test="rail-p1"]')!;
    act(() => { square.__props!.onPress(); });
    expect(nav.pushed, "its square opens it too").toEqual([member, member]);
    act(() => { (el.querySelector<El>('[data-test="rail-p2"]')!).__props!.onPress(); });
    expect(nav.pushed, "CONTROL: a drawn member's square only jumps").toHaveLength(2);
    pass(3000);
    expect(world.glanced.flat(), "the press is no read: the open's own rule reads it").not.toContain("p1");
  });
});

/**
 * A CONVERSATION OPENS ON ITS NEWEST, EVERY TIME (the c3 design; the four-message reopen case):
 * four members, the second and third taller than the screen, all unread. The first open lands at the
 * bottom end and reads the newest only. A reopen (the person left, or opened another conversation,
 * or pressed the row again inside the handoff grace) is a fresh open: it lands at the bottom end
 * again and reads nothing it never showed. The remembered offset outlived the visit, so the open
 * anchor stood down and the read rule looked from offset 0: it read q1 and q2, never shown.
 * A posture remount inside the visit still resumes its place.
 */
describe("a conversation opens on its newest, every time", () => {
  const tall = (id: string) => ({ ...memberOf(id, "Mara"), later: false });
  const a20 = (id: string) =>
    ({ ...mailOf(id, [tall("q1"), tall("q2"), tall("q3")]), from: { name: "Mara", address: "mara@fake.test" } });
  const CONTENT = 18 + 4142 + 34 + 180 + 100;
  const BOTTOM = CONTENT - 640;
  const layReopen = (el: HTMLElement) => {
    const v = views(el);
    native.content = CONTENT;
    lay(v.scroll, { y: 0, height: 640 });
    lay(v.padded, { y: 0, height: 4474 });
    lay(v.above, { y: 18, height: 4142 });
    for (const [mid, y, height] of [["q1", 0, 118], ["q2", 130, 2000], ["q3", 2142, 2000]] as const) {
      const p = v.member(mid);
      lay(p.panel, { y, height });
      lay(p.header, { y: 18, height: 22 });
      lay(p.body, { y: 50, height: 0 });
      lay(p.end, { y: height - 18, height: 0 });
    }
    lay(v.opened, { y: 18 + 4142 + 34, height: 180 });
    lay(v.from, { y: 0, height: 20 });
    lay(v.obody, { y: 120, height: 0 });
    lay(v.oend, { y: 180, height: 0 });
    act(() => { native.props!.onContentSizeChange?.(360, native.content); });
    flushNative();
  };
  const open = (id: string): HTMLElement => {
    native.offset = 0; native.content = 0; native.events = []; native.asked = [];
    world.glanced = [];
    const el = mountReader(id);
    layReopen(el);
    pass(3000);
    flushNative();
    return el;
  };
  const leave = (): void => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
  };
  const firstOpen = (id: string): void => {
    world.mail = a20(id);
    open(id);
    expect(native.offset, "the first open: the bottom end").toBe(BOTTOM);
    expect(world.glanced.flat(), "the first open reads the newest only").toEqual([id]);
    leave();
    world.mail = { ...world.mail, unread: false };
  };

  it("reopened after the person left: the bottom end, nothing read", () => {
    firstOpen("a4");
    pass(VISIT_HANDOFF_MS + 500);
    open("a4");
    expect(world.glanced.flat(), "the reopen read what it never showed").toEqual([]);
    expect(native.offset, "the reopen: the bottom end").toBe(BOTTOM);
  });

  it("reopened after another conversation: the bottom end, nothing read", () => {
    firstOpen("b4");
    const back = world.mail;
    world.mail = { ...mailOf("o1", []), earlier: [] };
    mountReader("o1");
    pass(500);
    leave();
    world.mail = back;
    open("b4");
    expect(world.glanced.flat(), "the reopen read what it never showed").toEqual([]);
    expect(native.offset, "the reopen: the bottom end").toBe(BOTTOM);
  });

  it("a row press inside the handoff grace opens afresh: the bottom end, nothing read", () => {
    firstOpen("c4");
    pass(500);
    endIdleVisit("c4"); // what the row press (list-detail openRow) does first
    open("c4");
    expect(world.glanced.flat(), "the reopen read what it never showed").toEqual([]);
    expect(native.offset, "the reopen: the bottom end").toBe(BOTTOM);
  });

  it("control: a posture remount inside the visit resumes its place", () => {
    world.mail = a20("d4");
    open("d4");
    act(() => { native.props!.onScroll?.({ nativeEvent: { contentOffset: { x: 0, y: 3000 } } }); });
    leave();
    pass(500);
    mountReader("d4");
    expect(native.props!.contentOffset, "the remount starts where the person stood").toEqual({ x: 0, y: 3000 });
  });
});

/**
 * A LETTER FILED INTO A CONVERSATION ALREADY READ is what its row opens (`filedIn`): the reader lands on it, between
 * the read letter above and the read newest below, and reads it; it is never passed over at the bottom end. The
 * same open without the fact lands at the bottom end, as every conversation opens on its newest.
 */
describe("a letter filed into a conversation already read", () => {
  const OPENED = 18 + 2000 + 34;
  const CONTENT = OPENED + 700 + 34 + 2000 + 100;
  const BOTTOM = CONTENT - 640;
  const NEWEST = OPENED + 700 + 34;
  const openFiled = (filedIn: boolean, id = "f2"): void => {
    world.mail = {
      ...mailOf(id, [{ ...memberOf("t1", "Mara"), seen: true }, { ...memberOf("t3", "Mara"), seen: true, later: true }]),
      ...(filedIn ? { filedIn: true } : {}),
    };
    native.offset = 0; native.content = CONTENT;
    const el = mountReader(id);
    const v = views(el);
    lay(v.scroll, { y: 0, height: 640 });
    lay(v.padded, { y: 0, height: CONTENT });
    lay(v.above, { y: 18, height: 2000 });
    const t1 = v.member("t1");
    lay(t1.panel, { y: 0, height: 2000 });
    lay(t1.header, { y: 18, height: 22 });
    lay(t1.body, { y: 50, height: 0 });
    lay(t1.end, { y: 1982, height: 0 });
    lay(v.opened, { y: OPENED, height: 700 });
    lay(v.from, { y: 0, height: 20 });
    lay(v.obody, { y: 120, height: 0 });
    lay(v.oend, { y: 700, height: 0 });
    lay(v.below, { y: OPENED + 700 + 34, height: 2000 });
    const t3 = v.member("t3");
    lay(t3.panel, { y: 0, height: 2000 });
    lay(t3.header, { y: 18, height: 22 });
    lay(t3.body, { y: 50, height: 0 });
    lay(t3.end, { y: 1982, height: 0 });
    act(() => { native.props!.onContentSizeChange?.(360, native.content); });
    flushNative();
    pass(3000);
    flushNative();
  };

  it("lands on the filed letter and reads it", () => {
    openFiled(true);
    expect(native.offset, "not the bottom end").not.toBe(BOTTOM);
    expect(native.offset, "the filed letter's top, less its air").toBeGreaterThanOrEqual(OPENED - 60);
    expect(native.offset).toBeLessThanOrEqual(OPENED);
    expect(world.glanced.flat(), "on screen, it is read").toEqual(["f2"]);
  });

  it("control: without the fact the open lands on the newest letter", () => {
    openFiled(false, "g2");
    expect(native.offset, "the newest letter's top, less its air").toBe(NEWEST - 8);
  });
});

type Geo = { width: number; view: number; heights: [number, number, number]; opened: number };
/** The tops in the scroll content, as the reader draws them: padded 18, gaps 12, 34 above the opened message. */
const tops = (g: Geo) => {
  const [a, b, c] = g.heights;
  const p1 = 18, p2 = p1 + a + 12, p3 = p2 + b + 12, opened = p3 + c + 34;
  return { p1, p2, p3, opened, content: opened + g.opened + 100 };
};
const layAt = (el: HTMLElement, g: Geo, told = true): void => {
  const v = views(el);
  const at = tops(g);
  const [a, b, c] = g.heights;
  lay(v.padded, { y: 0, height: at.content - 100, width: g.width });
  lay(v.above, { y: 18, height: a + b + c + 24, width: g.width });
  for (const [mid, h] of [["p1", a], ["p2", b], ["p3", c]] as const) {
    const p = v.member(mid);
    lay(p.panel, { y: at[mid] - 18, height: h, width: g.width - 40 });
    lay(p.header, { y: 18, height: 22 });
    lay(p.body, { y: 50, height: 0 });
    lay(p.end, { y: h - 18, height: 0 });
  }
  lay(v.opened, { y: at.opened, height: g.opened, width: g.width - 40 });
  lay(v.from, { y: 0, height: 20 });
  lay(v.obody, { y: 120, height: 0 });
  lay(v.oend, { y: g.opened, height: 0 });
  if (told) {
    native.content = at.content;
    native.view = g.view;
  }
  lay(v.scroll, { y: 0, height: g.view, width: g.width });
  act(() => { native.props!.onContentSizeChange?.(g.width, at.content); });
};
/** As `layAt`, in a device's order: the scroll view and its content first, then the column top down. A view past the new end clamps to it and reports. */
const layDown = (el: HTMLElement, g: Geo): void => {
  const v = views(el);
  const at = tops(g);
  const [a, b, c] = g.heights;
  native.content = at.content;
  native.view = g.view;
  const max = Math.max(0, at.content - g.view);
  if (native.offset > max) {
    native.offset = max;
    native.events.push(() => native.props?.onScroll?.({ nativeEvent: { contentOffset: { x: 0, y: max } } }));
  }
  lay(v.scroll, { y: 0, height: g.view, width: g.width });
  act(() => { native.props!.onContentSizeChange?.(g.width, at.content); });
  lay(v.padded, { y: 0, height: at.content - 100, width: g.width });
  lay(v.above, { y: 18, height: a + b + c + 24, width: g.width });
  for (const [mid, h] of [["p1", a], ["p2", b], ["p3", c]] as const) {
    const p = v.member(mid);
    lay(p.panel, { y: at[mid] - 18, height: h, width: g.width - 40 });
    lay(p.header, { y: 18, height: 22 });
    lay(p.body, { y: 50, height: 0 });
    lay(p.end, { y: h - 18, height: 0 });
  }
  lay(v.opened, { y: at.opened, height: g.opened, width: g.width - 40 });
  lay(v.from, { y: 0, height: 20 });
  lay(v.obody, { y: 120, height: 0 });
  lay(v.oend, { y: g.opened, height: 0 });
};

/**
 * A NEW WIDTH KEEPS THE PLACE (a rotation, a fold to the outer screen, a density change): every panel
 * reflows, so the offset the view kept points into another message. The reader keeps the message under
 * the view's top and how far into it, and lands there again once the panels have their new heights;
 * nothing turns read while it is on its way. Three members above the opened message, the second and
 * the third taller than the screen; the narrow width doubles every member's height.
 */
describe("a new width keeps the place in the conversation", () => {
  const WIDE: Geo = { width: 700, view: 400, heights: [150, 600, 600], opened: 300 };
  const NARROW: Geo = { width: 360, view: 640, heights: [200, 1200, 1200], opened: 400 };
  const thread = (unread: string[] = []) => ({
    ...mailOf("p4", ["p1", "p2", "p3"].map((id) => ({ ...memberOf(id, "Mara"), seen: !unread.includes(id), later: false }))),
    unread: false,
  });
  /** The person drags the reader to `y`. */
  const dragTo = (y: number): void => {
    act(() => { native.props!.onScrollBeginDrag?.(); });
    native.offset = y;
    act(() => { native.props!.onScroll?.({ nativeEvent: { contentOffset: { x: 0, y } } }); });
    act(() => { native.props!.onScrollEndDrag?.({ nativeEvent: { contentOffset: { x: 0, y } } }); });
  };
  const settle = (ms = 300): void => {
    for (let i = 0; i < ms; i += 16) { flushNative(); act(() => { vi.advanceTimersByTime(16); }); }
    flushNative();
  };

  for (const [from, to, name] of [[NARROW, WIDE, "a rotation to landscape"], [WIDE, NARROW, "a fold to the narrow screen"],
    [NARROW, { ...NARROW, width: 338, heights: [212, 1290, 1290], opened: 430 } as Geo, "a density change"]] as const) {
    it(`${name}: a member's top stays at the top, and a place inside a member stays as far into it`, () => {
      world.mail = thread();
      const el = mountReader("p4");
      layAt(el, from);
      settle();
      dragTo(tops(from).p3 - 8);
      settle();
      layAt(el, to);
      settle();
      expect(native.offset, "the third member's top, at the new width").toBe(tops(to).p3 - 8);

      dragTo(tops(to).p2 + to.heights[1] * 0.4);
      settle();
      layAt(el, from);
      settle();
      expect(native.offset, "40% into the second member, at the old width again").toBeCloseTo(tops(from).p2 + from.heights[1] * 0.4, 0);
    });
  }

  it("a fold that remounts the reader lands on the same message, not on the old offset", () => {
    world.mail = thread();
    const el = mountReader("p4");
    layAt(el, NARROW);
    settle();
    dragTo(tops(NARROW).p3 - 8);
    settle();
    act(() => root?.unmount());
    host?.remove();
    pass(300);
    const again = mountReader("p4");
    expect(native.props!.contentOffset, "the remount starts where the view stood").toEqual({ x: 0, y: tops(NARROW).p3 - 8 });
    layAt(again, WIDE);
    settle();
    expect(native.offset, "then lands on the third member's top at the new width").toBe(tops(WIDE).p3 - 8);
  });

  it("nothing turns read while the reader is on its way back to its place", () => {
    world.mail = thread(["p2"]);
    const el = mountReader("p4");
    layAt(el, NARROW);
    settle();
    dragTo(tops(NARROW).p3 - 8);
    settle(1000);
    expect(world.glanced.flat(), "the premise: the second member's top was never on screen").not.toContain("p2");
    // A narrower screen, its first member far taller: the old offset now stands at the second member's top.
    const tall: Geo = { ...NARROW, width: 320, heights: [tops(NARROW).p3 - 8 - 18 - 12 - 18 + 4, 1200, 1200] };
    expect(tops(tall).p2, "the premise: the second member's top is at the old offset").toBeLessThan(tops(NARROW).p3 - 8 + 40);
    native.stuck = true;
    layAt(el, tall);
    settle(1000);
    expect(native.offset, "the premise: the view has not moved yet").toBe(tops(NARROW).p3 - 8);
    expect(world.glanced.flat(), "the second member read under a place the person never chose").not.toContain("p2");
    native.stuck = false;
    settle(1000);
    expect(native.offset).toBe(tops(tall).p3 - 8);
    expect(world.glanced.flat()).not.toContain("p2");
  });

  /* ONE PANE TO TWO ON THE FOLDABLE: the two-pane reader is narrower and shorter, and the opened newest is
     one short message under two tall members, so the open lands at the end. The switch remounts the reader. */
  const PORTRAIT: Geo = { width: 700, view: 900, heights: [150, 1500, 1500], opened: 60 };
  const LANDSCAPE: Geo = { width: 620, view: 600, heights: [170, 1700, 1700], opened: 60 };
  const endOf = (g: Geo): number => tops(g).content - g.view;
  /** `into`: the content the new view mounts with, as Android lays it out before it applies the kept offset. */
  const remount = (gap = 300, into?: Geo): HTMLElement => {
    act(() => root?.unmount());
    host?.remove();
    pass(gap);
    if (into) { native.content = tops(into).content; native.view = into.view; }
    return mountReader("p4");
  };

  it("landed at the end, remounted from one pane to two and back: the newest stays in view, nothing read on the way", () => {
    forgetPaneScroll("msg:p4");
    world.mail = thread(["p1", "p2", "p3"]);
    layAt(mountReader("p4"), PORTRAIT);
    settle(1000);
    expect(native.offset, "the premise: the open lands at the end").toBe(endOf(PORTRAIT));
    for (const g of [LANDSCAPE, PORTRAIT]) {
      layAt(remount(), g);
      settle(1000);
      expect(native.offset, `the end again at ${g.width}dp`).toBe(endOf(g));
    }
    pass(3000);
    flushNative();
    expect(world.glanced.flat(), "no member's top was ever on screen").toEqual([]);
  });

  it("the person's own scroll to the very end, then a new width: the end again", () => {
    world.mail = thread();
    const el = mountReader("p4");
    layAt(el, PORTRAIT);
    settle();
    dragTo(tops(PORTRAIT).p2);
    dragTo(endOf(PORTRAIT));
    settle();
    layAt(el, LANDSCAPE);
    settle();
    expect(native.offset).toBe(endOf(LANDSCAPE));
  });

  it("control: scrolled up from the end into a member, a remount keeps that member's place, not the end", () => {
    forgetPaneScroll("msg:p4");
    world.mail = thread();
    layAt(mountReader("p4"), PORTRAIT);
    settle(1000);
    dragTo(tops(PORTRAIT).p3 + PORTRAIT.heights[2] * 0.4);
    settle();
    layAt(remount(), LANDSCAPE);
    settle(1000);
    expect(native.offset).toBeCloseTo(tops(LANDSCAPE).p3 + LANDSCAPE.heights[2] * 0.4, 0);
  });

  it("landed at the end on a loading body, remounted, then the body arrives: the newest's top, not the new end", () => {
    forgetPaneScroll("msg:p4");
    world.mail = thread();
    layAt(mountReader("p4"), PORTRAIT);
    settle(1000);
    const el = remount();
    layAt(el, LANDSCAPE);
    settle(1000);
    expect(native.offset, "the premise: the end at the two-pane width").toBe(endOf(LANDSCAPE));
    layAt(el, { ...LANDSCAPE, opened: 1400 });
    settle(1000);
    expect(native.offset).toBe(tops(LANDSCAPE).opened - 8);
  });

  it("a newest that fits one pane but not two: the remount shows its top", () => {
    forgetPaneScroll("msg:p4");
    world.mail = thread();
    const one: Geo = { ...PORTRAIT, opened: 700 };
    layAt(mountReader("p4"), one);
    settle(1000);
    expect(native.offset, "the premise: the open lands at the end").toBe(endOf(one));
    layAt(remount(), { ...LANDSCAPE, opened: 800 });
    settle(1000);
    expect(native.offset).toBe(tops(LANDSCAPE).opened - 8);
  });

  it("an open whose top is exactly the end, remounted, then a longer body: the newest's top, not the new end", () => {
    forgetPaneScroll("msg:p4");
    world.mail = thread();
    const exact: Geo = { ...PORTRAIT, opened: PORTRAIT.view - 108 };
    layAt(mountReader("p4"), exact);
    settle(1000);
    expect(native.offset, "the premise: the top less its air is the end").toBe(endOf(exact));
    expect(endOf(exact)).toBe(tops(exact).opened - 8);
    layAt(remount(), { ...LANDSCAPE, opened: 1400 });
    settle(1000);
    expect(native.offset).toBe(tops(LANDSCAPE).opened - 8);
  });

  /* THE 7.6in FOLDABLE: one pane 673dp wide; half-folded (the book posture) the reader remounts in a pane
     about half as wide and as tall; folded to the outer screen it takes 337dp, and its hinge passes a brief
     book posture on the way. The old offset then shows the third member's top. */
  const ONE: Geo = { width: 673, view: 760, heights: [120, 1500, 1500], opened: 60 };
  const BOOK: Geo = { width: 330, view: 760, heights: [200, 2700, 2700], opened: 110 };
  const OUTER: Geo = { width: 337, view: 760, heights: [200, 2650, 2650], opened: 108 };
  const quiet = (): void => { pass(3000); flushNative(); };
  const landAtEnd = (unread: string[]): HTMLElement => {
    forgetPaneScroll("msg:p4");
    world.mail = thread(unread);
    const el = mountReader("p4");
    layAt(el, ONE);
    settle(1000);
    expect(native.offset, "the premise: the open lands at the end").toBe(endOf(ONE));
    return el;
  };

  it("landed at the end, half-folded and unfolded: the end each time, nothing read", () => {
    landAtEnd(["p1", "p2", "p3"]);
    expect(tops(BOOK).p3 - endOf(ONE), "the premise: the old offset shows the third member's top").toBeGreaterThan(0);
    expect(tops(BOOK).p3 - endOf(ONE)).toBeLessThan(BOOK.view / 2);
    for (const g of [BOOK, ONE]) {
      layAt(remount(), g);
      settle(1000);
      quiet();
      expect(native.offset, `the end at ${g.width}dp`).toBe(endOf(g));
    }
    expect(world.glanced.flat()).toEqual([]);
  });

  it("landed at the end, folded to the outer screen and back: the end, nothing read", () => {
    const el = landAtEnd(["p1", "p2", "p3"]);
    layAt(el, OUTER);
    settle(1000);
    quiet();
    expect(native.offset).toBe(endOf(OUTER));
    layAt(el, ONE);
    settle(1000);
    quiet();
    expect(native.offset).toBe(endOf(ONE));
    expect(world.glanced.flat()).toEqual([]);
  });

  it("folded to the outer screen through a brief book posture: the end, nothing read", () => {
    landAtEnd(["p1", "p2", "p3"]);
    layAt(remount(100), BOOK);
    settle(150);
    const el = remount(100);
    layAt(el, ONE);
    settle(100);
    layAt(el, OUTER);
    settle(1000);
    quiet();
    expect(native.offset).toBe(endOf(OUTER));
    expect(world.glanced.flat()).toEqual([]);
  });

  /* THE WAY BACK, laid out in a device's order: the scroll view reports before the panels. The kept start of the
     wider pane is past the narrower one's end; the view applies it clamped, or drops it (`dropped`: it starts at 0). */
  const remountDown = (g: Geo, dropped: boolean, gap = 300): HTMLElement => {
    act(() => root?.unmount());
    host?.remove();
    pass(gap);
    if (dropped) { native.content = 0; native.offset = 0; }
    const el = mountReader("p4");
    layDown(el, g);
    settle(1000);
    quiet();
    return el;
  };
  const ringed = (el: HTMLElement): string[] =>
    all(el).filter((x) => (x.getAttribute("data-test") ?? "").startsWith("rail-") && x.__props?.accessibilityState?.selected === true)
      .map((x) => x.getAttribute("data-test")!.slice("rail-".length));

  for (const dropped of [false, true]) {
    const how = dropped ? "the kept start dropped" : "the kept start applied";
    for (const [one, other, name] of [[PORTRAIT, LANDSCAPE, "two panes"], [ONE, BOOK, "the book posture"]] as const) {
      it(`landed at the end, one pane to ${name} and back (${how}): the end each time, nothing read`, () => {
        forgetPaneScroll("msg:p4");
        world.mail = thread(["p1", "p2", "p3"]);
        layDown(mountReader("p4"), one);
        settle(1000);
        expect(native.offset, "the premise: the open lands at the end").toBe(endOf(one));
        expect(endOf(other), "the premise: the other end is past this one").toBeGreaterThan(endOf(one));
        const out: number[] = [];
        let el: HTMLElement | null = null;
        for (const g of [other, one]) { el = remountDown(g, dropped); out.push(native.offset); }
        expect({ out, read: world.glanced.flat(), ring: ringed(el!) }).toEqual({ out: [endOf(other), endOf(one)], read: [], ring: ["p4"] });
      });
    }

    it(`the person's own place deep in the third message on two panes, then one pane where it is past the end (${how}): the end, nothing read`, () => {
      forgetPaneScroll("msg:p4");
      world.mail = thread(["p1", "p2"]);
      layDown(mountReader("p4"), PORTRAIT);
      settle(1000);
      remountDown(LANDSCAPE, false);
      dragTo(tops(LANDSCAPE).p3 + LANDSCAPE.heights[2] * 0.7);
      settle(300);
      quiet();
      expect(tops(PORTRAIT).p3 + PORTRAIT.heights[2] * 0.7, "the premise: past the one-pane end").toBeGreaterThan(endOf(PORTRAIT));
      remountDown(PORTRAIT, dropped, 16);
      expect({ at: native.offset, read: world.glanced.flat() }).toEqual({ at: endOf(PORTRAIT), read: [] });
    });

    it(`control: 40% into the second message, one pane to two and back (${how}): the same place, nothing read`, () => {
      forgetPaneScroll("msg:p4");
      world.mail = thread(["p1", "p2", "p3"]);
      layDown(mountReader("p4"), PORTRAIT);
      settle(1000);
      dragTo(tops(PORTRAIT).p2 + PORTRAIT.heights[1] * 0.4);
      settle(300);
      quiet();
      const out: number[] = [];
      for (const g of [LANDSCAPE, PORTRAIT]) { remountDown(g, dropped, 100); out.push(Math.round(native.offset)); }
      const at = (g: Geo): number => Math.round(tops(g).p2 + g.heights[1] * 0.4);
      expect({ out, read: world.glanced.flat() }).toEqual({ out: [at(LANDSCAPE), at(PORTRAIT)], read: [] });
    });
  }

  it("landed at the end, remounted where the whole conversation fits (no scroll report): every member on screen is read", () => {
    landAtEnd(["p1", "p2", "p3"]);
    const FITS: Geo = { width: 673, view: 760, heights: [150, 150, 150], opened: 75 };
    expect(tops(FITS).content, "the premise: it fits").toBeLessThan(FITS.view);
    layAt(remount(300, FITS), FITS);
    settle(1000);
    quiet();
    expect(native.offset).toBe(0);
    expect(world.glanced.flat()).toEqual(expect.arrayContaining(["p1", "p2", "p3"]));
  });

  /* The hinge on the way to the outer screen: a remount at the inner width, where the whole conversation fits
     (the view clamps its kept start to 0 and reports nothing), then the outer width in the same reader, where it
     does not. Android applies the kept start once, at its first layout; content growing after it does not move
     the view. */
  const BOOK_END: Geo = { width: 330, view: 760, heights: [200, 200, 900], opened: 60 };
  const ONE_FITS: Geo = { width: 673, view: 760, heights: [90, 90, 330], opened: 40 };
  const OUTER_SHORT: Geo = { width: 337, view: 760, heights: [195, 195, 880], opened: 60 };
  const landAtBookEnd = (own: boolean): void => {
    forgetPaneScroll("msg:p4");
    world.mail = thread(["p1", "p2", "p3"]);
    layAt(mountReader("p4"), BOOK_END);
    settle(1000);
    expect(native.offset, "the premise: the open lands at the end").toBe(endOf(BOOK_END));
    if (own) { dragTo(endOf(BOOK_END) - 30); settle(100); dragTo(endOf(BOOK_END)); settle(300); }
    quiet();
    expect(world.glanced.flat(), "the premise: no member's top was on screen").toEqual([]);
    expect(tops(ONE_FITS).content, "the premise: it fits at the inner width").toBeLessThan(ONE_FITS.view);
  };

  for (const own of [false, true]) {
    it(`${own ? "the person's own end" : "landed at the end"} in the book pane, then one pane where it fits and the outer width in the same reader: the end, nothing read`, () => {
      landAtBookEnd(own);
      expect(endOf(OUTER_SHORT), "the premise: the kept start is past the outer end").toBeLessThan(endOf(BOOK_END));
      const el = remount(100, ONE_FITS);
      layAt(el, ONE_FITS);
      settle(100);
      layAt(el, OUTER_SHORT);
      settle(1000);
      quiet();
      expect({ at: native.offset, read: world.glanced.flat() }).toEqual({ at: endOf(OUTER_SHORT), read: [] });
    });
  }

  it("remounted where the conversation fits, then the opened message grows at the same width: its end, nothing read", () => {
    landAtBookEnd(false);
    const el = remount(100, ONE_FITS);
    layAt(el, ONE_FITS);
    settle(100);
    const GROWN: Geo = { ...ONE_FITS, opened: 600 };
    layAt(el, GROWN);
    settle(1000);
    quiet();
    expect({ at: native.offset, read: world.glanced.flat() }).toEqual({ at: endOf(GROWN), read: [] });
  });

  it("a remount whose view never reaches its place in the anchor's bound reads nothing until the person's own drag", () => {
    landAtEnd(["p1", "p2", "p3"]);
    native.stuck = true;
    layAt(remount(), BOOK);
    settle(3000);
    expect(native.offset, "the premise: the view stands at the old offset").toBe(endOf(ONE));
    expect(world.glanced.flat(), "read at a place nobody chose").toEqual([]);
    native.stuck = false;
    dragTo(tops(BOOK).p3 - 8);
    settle(1000);
    expect(world.glanced.flat(), "the person's drag reads what it shows").toEqual(["p3"]);
  });

  it("a dwell under way when the reader remounts starts over in the new mount", () => {
    landAtEnd(["p3"]);
    dragTo(tops(ONE).p3 - 100);
    settle(400);
    expect(world.glanced.flat(), "the premise: not read yet").toEqual([]);
    layAt(remount(), ONE);
    settle(160);
    expect(world.glanced.flat(), "the dwell carried across the remount").toEqual([]);
    settle(1200);
    expect(world.glanced.flat()).toEqual(["p3"]);
  });

  it("dragged to the very top, then a new width: the top, not an older place", () => {
    forgetPaneScroll("msg:p4");
    world.mail = thread();
    const el = mountReader("p4");
    layAt(el, NARROW);
    settle();
    dragTo(tops(NARROW).p3 - 8);
    settle();
    dragTo(0);
    settle();
    layAt(el, WIDE);
    settle(1000);
    expect(native.offset).toBe(0);
  });

  it("the kept place's member left the conversation across a remount: the newest's landing, nothing read", () => {
    landAtEnd(["p3"]);
    dragTo(tops(ONE).p2 - 9);
    settle(1000);
    expect(world.glanced.flat(), "the premise").toEqual([]);
    world.mail = { ...thread(["p3"]), earlier: thread(["p3"]).earlier.filter((x) => x.id !== "p2") };
    const v = views(remount());
    const opened = 18 + 120 + 12 + 1500 + 34, content = opened + 60 + 100;
    lay(v.padded, { y: 0, height: content - 100, width: 673 });
    lay(v.above, { y: 18, height: 1632, width: 673 });
    for (const [mid, y, height] of [["p1", 0, 120], ["p3", 132, 1500]] as const) {
      const p = v.member(mid);
      lay(p.panel, { y, height, width: 633 });
      lay(p.header, { y: 18, height: 22 });
      lay(p.body, { y: 50, height: 0 });
      lay(p.end, { y: height - 18, height: 0 });
    }
    lay(v.opened, { y: opened, height: 60, width: 633 });
    lay(v.from, { y: 0, height: 20 });
    lay(v.obody, { y: 40, height: 0 });
    lay(v.oend, { y: 60, height: 0 });
    native.content = content;
    lay(v.scroll, { y: 0, height: 760, width: 673 });
    act(() => { native.props!.onContentSizeChange?.(673, content); });
    settle(1500);
    quiet();
    expect({ at: native.offset, read: world.glanced.flat() }).toEqual({ at: content - 760, read: [] });
  });
});

/**
 * THE WALK IN THE READER (o9): the ring is the engine's walk over the reader's own layout — the first
 * message at the top, the last at the very end even when it is one line — and a press pins its square
 * until the person drags. Two members of 900dp above the opened message, which is one line; a 640dp
 * view over 1954dp of content.
 */
describe("the squares walk the conversation", () => {
  const TOPS = [18, 930, 1864];
  const CONTENT = 1954;
  const MAX = CONTENT - 640;
  const walk = threadWalk({ tops: TOPS, max: MAX, view: 640, opened: 2 });
  const conversation = (unread = false) => ({
    ...mailOf("p3", [{ ...memberOf("p1", "Ada"), seen: !unread, later: false }, { ...memberOf("p2", "Ben"), seen: !unread, later: false }]),
    unread,
  });
  const layThree = (el: HTMLElement): void => {
    const v = views(el);
    native.content = CONTENT;
    lay(v.scroll, { y: 0, height: 640 });
    lay(v.padded, { y: 0, height: CONTENT - 60 });
    lay(v.above, { y: 18, height: 1812 });
    for (const [mid, y] of [["p1", 0], ["p2", 912]] as const) {
      const p = v.member(mid);
      lay(p.panel, { y, height: 900 });
      lay(p.header, { y: 18, height: 22 });
      lay(p.body, { y: 50, height: 0 });
      lay(p.end, { y: 860, height: 0 });
    }
    lay(v.opened, { y: 1864, height: 30 });
    lay(v.from, { y: 0, height: 20 });
    lay(v.obody, { y: 20, height: 0 });
    lay(v.oend, { y: 30, height: 0 });
    act(() => { native.props!.onContentSizeChange?.(360, CONTENT); });
  };
  const settle = (ms = 300): void => {
    for (let i = 0; i < ms; i += 16) { flushNative(); act(() => { vi.advanceTimersByTime(16); }); }
    flushNative();
  };
  const ringed = (el: HTMLElement): string[] =>
    all(el).filter((x) => (x.getAttribute("data-test") ?? "").startsWith("rail-") && x.__props?.accessibilityState?.selected === true)
      .map((x) => x.getAttribute("data-test")!.slice("rail-".length));
  const dragTo = (y: number): void => {
    act(() => { native.props!.onScrollBeginDrag?.(); });
    native.offset = y;
    act(() => { native.props!.onScroll?.({ nativeEvent: { contentOffset: { x: 0, y } } }); });
    settle(64);
  };
  const press = (el: HTMLElement, mid: string): void => {
    const tap = all(el).find((x) => x.getAttribute("data-test") === `rail-${mid}`);
    act(() => { tap!.__props!.onPress(); });
    settle(64);
  };

  it("a finger held on a rail square shows its sheet beside the rail, never on it, and presses nothing; it goes after the finger", () => {
    vi.setSystemTime(new Date("2026-10-24T12:00:00Z"));
    const c = conversation();
    world.mail = { ...c, date: "2026-10-24T09:00:00Z", earlier: c.earlier.map((m, i) => ({ ...m, date: new Date(Date.UTC(2026, 9, 22 + i, 8, 10 + i)).toISOString() })) };
    const el = mountReader("p3");
    layThree(el);
    settle();
    const asked = native.asked.length;
    const tap = all(el).find((x) => x.getAttribute("data-test") === "rail-p2")!;
    const sheet = (): El | undefined => all(el).find((x) => x.__props?.testID === "mark-sheet");
    expect(tap.__props!.delayLongPress, "a hold is 380 ms").toBe(380);
    expect(sheet()).toBeUndefined();
    act(() => { tap.__props!.onLongPress(); });
    expect(sheet()?.textContent, "who, when, the first line").toBe("Benyesterday 08:11body of p2");
    expect(Number(sheet()!.__props!.style.left), "beside the rail, never on its squares").toBeGreaterThanOrEqual(22);
    expect(native.asked.length, "the hold pressed nothing").toBe(asked);
    act(() => { tap.__props!.onPressOut(); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(sheet(), "it stays a moment after the finger").toBeDefined();
    act(() => { vi.advanceTimersByTime(200); });
    expect(sheet(), "then goes").toBeUndefined();
  });

  it("a held sheet goes at once on a press of another square, or a drag of the reader", () => {
    world.mail = conversation();
    const el = mountReader("p3");
    layThree(el);
    lay(all(el).find((x) => String(x.__props?.accessibilityRole) === "toolbar"), { y: 0, height: 200 });
    settle();
    const tap = (mid: string): Record<string, any> => all(el).find((x) => x.getAttribute("data-test") === `rail-${mid}`)!.__props!;
    const sheet = (): El | undefined => all(el).find((x) => x.__props?.testID === "mark-sheet");
    const holdP2 = (): void => { act(() => { tap("p2").onLongPress(); tap("p2").onPressOut(); }); expect(sheet()).toBeDefined(); };
    holdP2();
    act(() => { vi.advanceTimersByTime(300); });
    act(() => { tap("p1").onPressIn(); });
    expect(sheet(), "the finger down on another square").toBeUndefined();
    holdP2();
    act(() => { tap("p1").onPress(); });
    expect(sheet(), "the press").toBeUndefined();
    holdP2();
    act(() => { native.props!.onScrollBeginDrag(); });
    expect(sheet(), "the reader's drag").toBeUndefined();
  });

  it("opened on its newest the newest is ringed; the top rings the first, the very end the one-line last", () => {
    forgetPaneScroll("msg:p3"); // a fresh open: its landing pins the newest
    world.mail = conversation();
    const el = mountReader("p3");
    layThree(el);
    settle();
    expect(ringed(el)).toEqual(["p3"]);
    dragTo(0);
    expect(ringed(el), "at the top only the first").toEqual(["p1"]);
    dragTo(MAX);
    expect(ringed(el), "at the very end the last, one line long").toEqual(["p3"]);
  });

  it("a press lands that message's top on the reading line and holds its ring until the person drags", () => {
    world.mail = conversation();
    const el = mountReader("p3");
    layThree(el);
    settle();
    dragTo(0);
    press(el, "p2");
    expect(native.asked.at(-1)).toBe(walk.scrollFor(1));
    expect(ringed(el)).toEqual(["p2"]);
    act(() => { native.props!.onScroll?.({ nativeEvent: { contentOffset: { x: 0, y: walk.scrollFor(1) } } }); });
    settle(64);
    expect(ringed(el), "the jump's own scroll does not move a pressed ring").toEqual(["p2"]);
    dragTo(MAX);
    expect(ringed(el), "the person's drag gives the ring back to the walk").toEqual(["p3"]);
  });

  it("a scroll the app did not make, with no drag (a screen reader's, a status-bar tap), gives the ring back on the rail and the strip", () => {
    world.mail = conversation();
    forgetPaneScroll("msg:p3"); // a fresh open: its landing pins the newest
    const el = mountReader("p3");
    layThree(el);
    settle();
    expect(ringed(el)).toEqual(["p3"]);
    native.offset = 0;
    act(() => { native.props!.onScroll?.({ nativeEvent: { contentOffset: { x: 0, y: 0 } } }); });
    act(() => { native.props!.onMomentumScrollEnd?.({ nativeEvent: { contentOffset: { x: 0, y: 0 } } }); });
    settle(64);
    expect(ringed(el), "at the top the first, on the rail").toEqual(["p1"]);
    expect(place.threadPlace()?.here, "and on the list row's strip").toBe("p1");
    press(el, "p2");
    expect(ringed(el)).toEqual(["p2"]);
    native.offset = MAX;
    act(() => { native.props!.onScroll?.({ nativeEvent: { contentOffset: { x: 0, y: MAX } } }); });
    settle(64);
    expect(ringed(el), "a pressed ring goes too").toEqual(["p3"]);
    expect(place.threadPlace()?.here).toBe("p3");
  });

  it("the list's strip hears where the reader stopped, and keeps it once the reader is gone", () => {
    world.mail = conversation();
    const el = mountReader("p3");
    layThree(el);
    settle();
    dragTo(walk.scrollFor(1));
    expect(place.threadPlace()?.items.map((it) => it.id)).toEqual(["p1", "p2", "p3"]);
    expect(place.threadPlace()?.here).toBe("p2");
    act(() => root?.unmount());
    root = null;
    expect(place.threadPlace()?.here, "back on the list, the row is ringed where the person stopped").toBe("p2");
    world.mail = { ...mailOf("o1", []), earlier: [] };
    mountReader("o1");
    expect(place.threadPlace(), "a single message opened: no row carries the strip").toBeNull();
  });

  it("a member's text or file that arrives after the open reaches the strip's sheet", () => {
    const c = conversation();
    world.mail = { ...c, earlier: c.earlier.map((x) => ({ ...x, body: "" })) };
    mountReader("p3");
    expect(place.threadPlace()?.items[0]).not.toHaveProperty("line");
    world.mail = { ...c, earlier: c.earlier.map((x, i) => (i === 0 ? { ...x, attachments: [{ id: "f1", filename: "plan.pdf", size: "1 KB", inline: false, mime: "application/pdf", state: "idle" }] } : x)) };
    act(() => root!.render(h(MessageReader, { id: "p3" })));
    expect(place.threadPlace()?.items[0]).toMatchObject({ id: "p1", line: "body of p1", file: true });
  });

  it("with the reader mounted beside the list, a strip press jumps it as its own square does", () => {
    world.mail = conversation();
    const el = mountReader("p3");
    layThree(el);
    settle();
    let opened = false;
    act(() => { opened = !place.pressThreadPlace("p2"); });
    settle(64);
    expect(opened, "nothing to open: the reader is there").toBe(false);
    expect(native.asked.at(-1)).toBe(walk.scrollFor(1));
    expect(ringed(el)).toEqual(["p2"]);
  });

  it("a strip press with no reader mounted: the row's open lands on the pressed member, and the newest, never shown, is not read", () => {
    world.mail = conversation(true);
    place.publishThreadPlace([{ id: "p1", kind: "unread", sender: "Ada" }, { id: "p2", kind: "unread", sender: "Ben" },
      { id: "p3", kind: "unread", sender: "Ben" }], "p3");
    expect(place.pressThreadPlace("p2"), "no reader: the row opens").toBe(false);
    forgetPaneScroll("msg:p3"); // the row's open is a fresh open (list-detail's `endIdleVisit`)
    const el = mountReader("p3");
    layThree(el);
    settle(1000);
    expect(native.offset, "landed with the pressed member's top on the line").toBe(walk.scrollFor(1));
    expect(ringed(el)).toEqual(["p2"]);
    expect(place.threadPending(), "the press is taken").toBeNull();
    pass(3000);
    flushNative();
    expect(world.glanced.flat(), "the newest was never on screen").not.toContain("p3");
  });

  it("a strip landing is spent by the person's own press: a rotation after it keeps the end, and a member never shown stays unread", () => {
    const NARROW: Geo = { width: 360, view: 640, heights: [1400, 320, 1400], opened: 60 };
    const WIDE: Geo = { width: 700, view: 400, heights: [700, 140, 700], opened: 40 };
    world.mail = {
      ...mailOf("p4", ["p1", "p2", "p3"].map((id) => ({ ...memberOf(id, "Mara"), seen: id === "p1", later: false }))),
      unread: false,
    };
    place.publishThreadPlace([{ id: "p1", kind: "read", sender: "Mara" }, { id: "p2", kind: "unread", sender: "Mara" },
      { id: "p3", kind: "unread", sender: "Mara" }, { id: "p4", kind: "read", sender: "Mara" }], "p4");
    expect(place.pressThreadPlace("p2"), "no reader: the row opens").toBe(false);
    forgetPaneScroll("msg:p4");
    const el = mountReader("p4");
    layAt(el, NARROW);
    settle(1500);
    expect(native.offset, "the premise: landed on the second member").toBeLessThan(tops(NARROW).p2);
    press(el, "p4");
    settle(1500);
    expect(native.offset, "the person's press: the end").toBe(tops(NARROW).content - NARROW.view);
    layAt(el, WIDE);
    settle(1500);
    pass(2000);
    flushNative();
    expect(native.offset, "the end at the new width").toBe(tops(WIDE).content - WIDE.view);
    expect(world.glanced.flat(), "the third member's top was never on screen").toEqual(["p2"]);
  });

  it("a strip landing on the first message that needed no scroll survives a half-fold and an unfold: the first in view, the newest unread", () => {
    world.mail = {
      ...mailOf("p4", ["p1", "p2", "p3"].map((id) => ({ ...memberOf(id, "Mara"), seen: true, later: false }))),
      unread: true,
    };
    place.publishThreadPlace([{ id: "p1", kind: "read", sender: "Mara" }, { id: "p2", kind: "read", sender: "Mara" },
      { id: "p3", kind: "read", sender: "Mara" }, { id: "p4", kind: "unread", sender: "Mara" }], "p4");
    expect(place.pressThreadPlace("p1"), "no reader: the row opens").toBe(false);
    forgetPaneScroll("msg:p4");
    const OUTER: Geo = { width: 337, view: 760, heights: [1400, 1400, 1400], opened: 300 };
    const BOOK: Geo = { width: 330, view: 760, heights: [1430, 1430, 1430], opened: 310 };
    const ONE: Geo = { width: 673, view: 760, heights: [700, 700, 700], opened: 150 };
    let el = mountReader("p4");
    layAt(el, OUTER);
    settle(1500);
    expect([native.offset, ringed(el)], "the premise: landed on the first, no scroll").toEqual([0, ["p1"]]);
    for (const g of [BOOK, ONE]) {
      act(() => root?.unmount());
      host?.remove();
      pass(100);
      el = mountReader("p4");
      layAt(el, g);
      settle(1500);
      expect([native.offset, ringed(el)], `the first at ${g.width}dp`).toEqual([0, ["p1"]]);
    }
    pass(3000);
    flushNative();
    expect(world.glanced.flat(), "the newest was never on screen").not.toContain("p4");
  });
});

/**
 * AN ARRIVAL NEVER MOVES THE READER: the open held at the conversation's end (a short newest under two tall
 * members) re-aimed on every layout, so a reply drawn below it loosened the clamp, scrolled the reader and
 * read the reply with no input. The anchor and every kept place stand in the conversation the visit knew.
 */
describe("a reply that arrives below the opened message never moves the reader or reads itself", () => {
  const G: Geo = { width: 700, view: 900, heights: [150, 1500, 1500], opened: 60 };
  const NARROWER: Geo = { width: 620, view: 900, heights: [170, 1700, 1700], opened: 60 };
  const endOf = (g: Geo): number => tops(g).content - g.view;
  const settle = (ms = 300): void => {
    for (let i = 0; i < ms; i += 16) { flushNative(); act(() => { vi.advanceTimersByTime(16); }); }
    flushNative();
  };
  const conversation = (extra: { id: string; seen?: boolean; mine?: boolean }[] = []) => ({
    ...mailOf("p4", [
      ...["p1", "p2", "p3"].map((id) => ({ ...memberOf(id, "Mara"), later: false })),
      ...extra.map((x) => ({ ...memberOf(x.id, "Person 04"), later: true, seen: x.seen ?? false, ...(x.mine ? { mine: true } : {}) })),
    ]),
    unread: true,
  });
  const dragTo = (y: number): void => {
    act(() => { native.props!.onScrollBeginDrag?.(); });
    native.offset = y;
    act(() => { native.props!.onScroll?.({ nativeEvent: { contentOffset: { x: 0, y } } }); });
    act(() => { native.props!.onScrollEndDrag?.({ nativeEvent: { contentOffset: { x: 0, y } } }); });
  };
  /** Members below the opened message, top down, in a device's order: the content first, then the column. */
  const layBelow = (el: HTMLElement, g: Geo, rows: [string, number][]): void => {
    const belowY = tops(g).opened + g.opened + 34;
    const inner = rows.reduce((s, [, hh], i) => s + hh + (i > 0 ? 12 : 0), 0);
    native.content = belowY + inner + 100;
    act(() => { native.props!.onContentSizeChange?.(g.width, native.content); });
    lay(views(el).padded, { y: 0, height: native.content - 100, width: g.width });
    lay(views(el).below, { y: belowY, height: inner, width: g.width });
    let y = 0;
    for (const [mid, hh] of rows) {
      const p = views(el).member(mid);
      lay(p.panel, { y, height: hh, width: g.width - 40 });
      lay(p.header, { y: 18, height: 22 });
      lay(p.body, { y: 50, height: 0 });
      lay(p.end, { y: hh - 18, height: 0 });
      y += hh + 12;
    }
  };
  const rerender = (mail: unknown): void => {
    world.mail = mail;
    act(() => root!.render(h(MessageReader, { id: "p4" })));
  };
  /** A fresh open at G, untouched: it lands clamped at the end. */
  const openAtEnd = (): HTMLElement => {
    forgetPaneScroll("msg:p4");
    world.mail = conversation();
    const el = mountReader("p4");
    layAt(el, G);
    settle(1000);
    expect(native.offset, "the premise: the open lands at the end").toBe(endOf(G));
    return el;
  };
  const quiet = (): void => { pass(3000); flushNative(); };

  /* THE REPLY THE PERSON SENT from the composer over this reader is the exception (`sent-reveal.ts`): once drawn,
     the reader scrolls once to show it — at once here, as this theme asks for reduced motion. */
  const send = (phase: "pressed" | "sent"): void => act(() => { noteReplySend("p4", phase); });
  it("the person's own reply, sent from the composer over the reader: the reader scrolls once to show its bottom", () => {
    const el = openAtEnd();
    quiet();
    send("pressed");
    send("sent");
    rerender(conversation([{ id: "p5", seen: true, mine: true }]));
    layBelow(el, G, [["p5", 600]]);
    settle(1000);
    quiet();
    const belowY = tops(G).opened + G.opened + 34;
    expect(native.offset, "the reply under the fold").toBe(belowY + 600 - G.view + 16);
    rerender(conversation([{ id: "p5", seen: true, mine: true }]));
    settle(1000);
    quiet();
    expect(native.offset, "once, and the anchor does not take it back").toBe(belowY + 600 - G.view + 16);
  });

  it("the person dragged after pressing Send: their own reply moves nothing", () => {
    const el = openAtEnd();
    quiet();
    send("pressed");
    dragTo(endOf(G) - 200);
    send("sent");
    rerender(conversation([{ id: "p5", seen: true, mine: true }]));
    layBelow(el, G, [["p5", 600]]);
    settle(1000);
    quiet();
    expect(native.offset).toBe(endOf(G) - 200);
  });

  /* A Sent folder made after connecting: the copy is drawn before a mailbox read names its folder, and is the
     person's own only once that read lands. */
  const lateMine = (dragged: boolean): { offset: number; square: string } => {
    const el = openAtEnd();
    quiet();
    send("pressed");
    if (dragged) dragTo(endOf(G) - 200);
    send("sent");
    rerender(conversation([{ id: "p5", seen: true }]));
    layBelow(el, G, [["p5", 600]]);
    settle(1000);
    quiet();
    expect(native.offset, "a reply nobody knew as the person's own moved the reader").toBe(dragged ? endOf(G) - 200 : endOf(G));
    rerender(conversation([{ id: "p5", seen: true, mine: true }]));
    layBelow(el, G, [["p5", 600]]);
    settle(1000);
    quiet();
    const square = all(el).find((x) => x.__props?.testID === "rail-p5");
    return { offset: native.offset, square: String(square?.__props?.accessibilityLabel ?? "") };
  };
  it("a copy the next mailbox read names as the person's own: eased in once, its square 'sent by you'", () => {
    const r = lateMine(false);
    expect(r.offset).toBe(tops(G).opened + G.opened + 34 + 600 - G.view + 16);
    expect(r.square).toContain("sent by you");
  });
  it("control: dragged after Send, the copy named later as the person's own moves nothing", () => {
    expect(lateMine(true).offset).toBe(endOf(G) - 200);
  });

  it("an untouched open at the end: the reply is drawn, the reader stays and the reply stays unread", () => {
    const el = openAtEnd();
    quiet();
    const asked0 = native.asked.length;
    rerender(conversation([{ id: "p5" }]));
    layBelow(el, G, [["p5", 600]]);
    settle(1000);
    quiet();
    expect(native.offset, "the reader moved by itself").toBe(endOf(G));
    expect(native.asked.slice(asked0).filter((y) => y !== endOf(G)), "no scroll asked away from where it stands").toEqual([]);
    expect(world.glanced.flat(), "the reply read with no input").not.toContain("p5");
  });

  it("the reply's panel reported before the content: still no move", () => {
    const el = openAtEnd();
    const asked0 = native.asked.length;
    rerender(conversation([{ id: "p5" }]));
    const belowY = tops(G).opened + G.opened + 34;
    const p5 = views(el).member("p5");
    lay(views(el).below, { y: belowY, height: 600, width: G.width });
    lay(p5.panel, { y: 0, height: 600, width: G.width - 40 });
    lay(p5.header, { y: 18, height: 22 });
    lay(p5.body, { y: 50, height: 0 });
    lay(p5.end, { y: 582, height: 0 });
    native.content = belowY + 600 + 100;
    act(() => { native.props!.onContentSizeChange?.(G.width, native.content); });
    lay(views(el).padded, { y: 0, height: native.content - 100, width: G.width });
    settle(1000);
    quiet();
    expect(native.offset).toBe(endOf(G));
    expect(native.asked.slice(asked0).filter((y) => y !== endOf(G))).toEqual([]);
    expect(world.glanced.flat()).not.toContain("p5");
  });

  it("a reply drawn between the opened message and a later member it knew: the reader stays", () => {
    forgetPaneScroll("msg:p4");
    world.mail = conversation([{ id: "p6", seen: true }]);
    const el = mountReader("p4");
    layAt(el, G);
    layBelow(el, G, [["p6", 200]]);
    settle(1000);
    const before = native.offset;
    expect(before, "the premise: landed at the end").toBe(native.content - G.view);
    quiet();
    rerender(conversation([{ id: "p5" }, { id: "p6", seen: true }]));
    layBelow(el, G, [["p5", 600], ["p6", 200]]);
    settle(1000);
    quiet();
    // In view by layout alone (drawn between members on screen), so it reads by the shipped rule.
    expect(native.offset).toBe(before);
  });

  it("the person's own scroll to the very end, a reply, then a new width: the end the visit knew, the reply unread", () => {
    forgetPaneScroll("msg:p4");
    world.mail = conversation();
    const el = mountReader("p4");
    layAt(el, G);
    settle(1000);
    dragTo(tops(G).p2);
    settle(100);
    dragTo(endOf(G));
    settle(300);
    rerender(conversation([{ id: "p5" }]));
    layBelow(el, G, [["p5", 600]]);
    settle(1000);
    quiet();
    expect(native.offset).toBe(endOf(G));
    layAt(el, NARROWER);
    layBelow(el, NARROWER, [["p5", 680]]);
    settle(1000);
    quiet();
    expect(native.offset, "the known end at the new width").toBe(endOf(NARROWER));
    expect(world.glanced.flat(), "the reply read after a new width, never scrolled to").not.toContain("p5");
  });

  it("an untouched open at the end, a reply, then a remount at another width and back: the known end, the reply unread", () => {
    let el = openAtEnd();
    rerender(conversation([{ id: "p5" }]));
    layBelow(el, G, [["p5", 600]]);
    settle(1000);
    const out: number[] = [];
    for (const [g, reply] of [[NARROWER, 680], [G, 600]] as const) {
      act(() => root?.unmount());
      host?.remove();
      pass(300);
      el = mountReader("p4");
      layAt(el, g);
      layBelow(el, g, [["p5", reply]]);
      settle(1000);
      quiet();
      out.push(native.offset);
    }
    expect(out).toEqual([endOf(NARROWER), endOf(G)]);
    expect(world.glanced.flat()).not.toContain("p5");
  });

  it("a strip landing on the newest, untouched, then a reply: the reader stays, the reply unread", () => {
    world.mail = conversation();
    place.publishThreadPlace([{ id: "p1", kind: "unread", sender: "Mara" }, { id: "p2", kind: "unread", sender: "Mara" },
      { id: "p3", kind: "unread", sender: "Mara" }, { id: "p4", kind: "unread", sender: "Ben" }], "p3");
    expect(place.pressThreadPlace("p4")).toBe(false);
    forgetPaneScroll("msg:p4");
    const el = mountReader("p4");
    layAt(el, G);
    settle(1000);
    const before = native.offset;
    rerender(conversation([{ id: "p5" }]));
    layBelow(el, G, [["p5", 600]]);
    settle(1000);
    quiet();
    expect(native.offset).toBe(before);
    expect(world.glanced.flat()).not.toContain("p5");
  });

  it("control: dragged up into the third member first, the arrival leaves the reader there and the reply unread", () => {
    const el = openAtEnd();
    const y = tops(G).p3 + 400;
    dragTo(y);
    settle(300);
    rerender(conversation([{ id: "p5" }]));
    layBelow(el, G, [["p5", 600]]);
    settle(1000);
    quiet();
    expect(native.offset).toBe(y);
    expect(world.glanced.flat()).not.toContain("p5");
  });

  it("control: after the arrival the person's own drag reaches the reply, and it reads", () => {
    const el = openAtEnd();
    rerender(conversation([{ id: "p5" }]));
    layBelow(el, G, [["p5", 600]]);
    settle(1000);
    quiet();
    expect(world.glanced.flat(), "the premise: not read before the drag").not.toContain("p5");
    dragTo(native.content - G.view);
    settle(300);
    quiet();
    expect(world.glanced.flat()).toContain("p5");
  });
});

describe("each member names who wrote it", () => {
  it("its sender line carries the name and the address, its title stays under it, the opened line is unchanged", () => {
    const ada = { ...memberOf("m1", "Ada"), address: "ada@fake.test" };
    const cy = { ...memberOf("m2", "Cy"), address: "cy@fake.test", face: "Forwarded to Dee" };
    world.mail = mailOf("o1", [ada, cy]);
    const el = mountReader("o1");
    const v = views(el);
    for (const [id, name, address, title] of [["m1", "Ada", "ada@fake.test", "Q3 plan"], ["m2", "Cy", "cy@fake.test", "Forwarded to Dee"]]) {
      const m = v.member(id);
      expect(m.header!.textContent, "the read rule's sender line is the one that names the sender").toBe(`${name}${address}09:00`);
      const titleEl = [...m.panel.querySelectorAll("span")].find((s) => s.textContent === title)!;
      expect(m.header!.compareDocumentPosition(titleEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(titleEl.compareDocumentPosition(m.body!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(v.from!.textContent).toBe("Benben@fake.test10:00");
  });
});

describe("Mark unread has one home on the reader", () => {
  /** The ⋯ taps in a sender line. */
  const dots = (line: Element | undefined): El[] =>
    all(line!).filter((x) => x.__props?.accessibilityLabel === Copy.readerMessageActions);
  const read = (unreadMember = false) => ({
    ...mailOf("o1", [{ ...memberOf("m1", "Ada"), seen: !unreadMember }]),
    unread: false,
  });

  for (const mode of ["compact", "bar"] as const) {
    it(`${mode}: the bar's ⋯ carries Mark unread, so the opened message's head has no ⋯; a member's stays`, () => {
      verbs.mode = mode;
      world.mail = read();
      const v = views(mountReader("o1"));
      expect(dots(v.from), "the opened head").toEqual([]);
      expect(dots(v.member("m1").header), "a member's own ⋯ marks that member").toHaveLength(1);
    });
  }

  it("rail: the rail's ⋯ carries no Mark unread, so the head keeps its ⋯", () => {
    verbs.mode = "rail";
    world.mail = read();
    expect(dots(views(mountReader("o1")).from)).toHaveLength(1);
  });

  it("compact, a member still unread: the bar's slot reads Mark as read, so the head keeps Mark unread", () => {
    world.mail = read(true);
    expect(dots(views(mountReader("o1")).from)).toHaveLength(1);
  });
});

it("shows the refusal and its two answers at the affected letter", () => {
  refused.rows = [{ id: "row", key: "intent", at: 1, attempts: 1, retryable: false, superseded: false,
    refusedCode: "policy", error: { code: "policy", message: "This folder is read-only.", status: 422 },
    mutation: { kind: "move", messageId: "affected", folder: "Archive" } }];
  world.mail = mailOf("affected", []);
  const reader = mountReader("affected");
  expect(reader!.textContent).toContain("This folder is read-only.");
  expect(Array.from(reader!.querySelectorAll("button")).map(b => b.textContent)).toEqual(expect.arrayContaining(["Try again", "Discard"]));
});
