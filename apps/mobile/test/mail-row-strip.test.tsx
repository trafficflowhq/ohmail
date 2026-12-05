/** @vitest-environment jsdom */
/**
 * THE LIST ROW FOLLOWS THE READER (o9), rendered: the Ohbox screen over its real rows, under React
 * DOM with React Native's primitives drawn as divs that keep their props. The conversation the
 * reader showed last carries its squares under the row (the strip), ringed where the person stopped;
 * a press on one opens the row and leaves that member for the reader to land on; another
 * conversation opening moves the strip there. The strip rides the row's swipe surface, but a drag
 * that starts on it never swipes the row.
 */
import { createElement as h, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pan = vi.hoisted(() => ({ configs: [] as Record<string, any>[] }));
/** The theme's reduced motion, and each layout step configured to move. */
const motion = vi.hoisted(() => ({ reduce: true, steps: 0 }));

vi.mock("react-native", async () => {
  const React = await import("react");
  const keep = (props: any) => (el: any) => { if (el) el.__props = props; };
  const host = (name: string) => (props: any) =>
    React.createElement("div", { "data-rn": name, "data-test": props.testID, ref: keep(props) }, props.children);
  return {
    View: host("View"),
    Text: host("Text"),
    ScrollView: host("ScrollView"),
    LayoutAnimation: { configureNext: () => { motion.steps++; }, create: () => ({}), Types: {}, Properties: {} },
    Pressable: host("Pressable"),
    Animated: {
      View: host("Animated"),
      Value: class { setValue() {} },
      ValueXY: class { x = { interpolate: () => 0 }; setValue() {} },
      spring: () => ({ start: () => undefined }),
      timing: () => ({ start: () => undefined }),
    },
    Easing: { bezier: () => (x: number) => x },
    PanResponder: {
      create: (cfg: Record<string, any>) => { pan.configs.push(cfg); return { panHandlers: { "data-pan": pan.configs.length - 1 } }; },
    },
    AppState: { addEventListener: () => ({ remove: () => undefined }), currentState: "active" },
    Platform: { OS: "android", select: (o: any) => o.android ?? o.default },
    StyleSheet: { absoluteFill: {}, create: (s: any) => s, hairlineWidth: 1 },
  };
});

vi.mock("../src/ui/base", async () => {
  const React = await import("react");
  const keep = (props: any) => (el: any) => { if (el) el.__props = props; };
  const box = (name: string) => (p: any) =>
    React.createElement("div", { "data-rn": name, "data-test": p.testID, ref: keep(p) }, p.children);
  return {
    Badge: () => null, TagChip: () => null, Button: (p: any) => React.createElement("button", null, p.label), Empty: () => null, Tail: () => null,
    Panel: box("Panel"), Screen: box("Screen"), Tap: box("Tap"), TapRow: box("TapRow"),
    Txt: (p: any) => React.createElement("span", { ref: keep(p) }, p.children),
  };
});
vi.mock("../src/theme", () => ({
  useTheme: () => ({
    c: new Proxy({}, { get: () => "#000" }),
    radius: new Proxy({}, { get: () => 8 }),
    get reduceMotion() { return motion.reduce; },
    lift: () => ({}),
  }),
}));
vi.mock("expo-router", () => ({
  useFocusEffect: () => undefined,
  useIsFocused: () => true,
  useNavigation: () => ({ getState: () => ({ index: 0, routes: [{ name: "index" }] }), addListener: () => () => undefined }),
}));

const lists = vi.hoisted(() => ({ fresh: [] as any[], opened: [] as string[], messages: {} as Record<string, any> }));
const refused = vi.hoisted(() => ({ rows: [] as import("../src/state/live").AbandonedMutation[] }));
vi.mock("../src/state/world", () => ({
  useEngineQueuesAsk: () => () => undefined,
  useWorld: () => ({
    abandoned: refused.rows,
    ohbox: { resurfaced: [], fresh: lists.fresh, seen: [], total: lists.fresh.length, meta: "", unreadIds: [], unscreened: null, filed: null },
    doorbell: { initials: [], count: 0 },
    boot: { settled: true, syncFailure: false, firstSync: null },
    standalone: false,
    mailboxes: { known: false, rows: [] },
    rowOpenTarget: (id: string) => `${id}-target`,
    message: (id: string) => lists.messages[id],
    actions: { markOhboxVisit: () => undefined, markAllSeen: () => undefined, screenUnscreened: async () => true },
  }),
}));
vi.mock("../src/state/live", () => ({
  readerZone: () => "UTC",
  ohboxVisitStep: (v: unknown) => ({ next: v, leave: false }),
  firstSyncReadingSaid: () => null,
  moveTargetsFor: () => [],
  moveTargetLabel: () => "",
}));
vi.mock("../src/ui/list-detail", () => ({
  ListDetail: (p: { list: ReactNode }) => p.list,
  useListDetail: () => ({ open: null, openRow: (id: string) => { lists.opened.push(id); }, close: () => undefined }),
}));
vi.mock("../src/ui/MailList", async () => {
  const React = await import("react");
  return {
    MailList: (p: any) => React.createElement("div", null, ...p.groups.flatMap((g: any) =>
      g.rows.map((r: any) => React.createElement("div", { key: r.id, "data-row": r.id }, p.renderRow(r))))),
  };
});
vi.mock("../src/engine/organizer-session", () => ({
  onOrganizerState: () => () => undefined, organizerStateVersion: () => 0, readingAtConnectSaid: () => null, sayReadingAtConnect: () => undefined,
}));
vi.mock("../src/state/pull", () => ({ usePullToSync: () => undefined }));
vi.mock("../src/ui/OhboxWhere", () => ({ OhboxWhere: () => null }));
vi.mock("../src/ui/chrome", () => ({ Doorbell: () => null, StateKnock: () => null, TopBar: () => null }));
vi.mock("../src/ui/MarkAllRead", () => ({ MarkAllRead: () => null, VIEW_HEAD_ROW: {} }));
vi.mock("../src/ui/MessageReader", () => ({ MessageReader: () => null }));
vi.mock("../src/ui/OrganizerStrip", () => ({ OrganizerStrip: () => null, useStandaloneClaim: () => ({ claim: null, strip: null }) }));
vi.mock("../src/ui/not-organizing", () => ({ knockSlotOf: () => ({ k: "none" }), noneOrganizedWhy: () => null, notOrganizingSay: () => "" }));
vi.mock("../src/ui/WaitingStrip", () => ({ WaitingStrip: () => null }));
vi.mock("../src/ui/MailListMenu", () => ({ MailListMenu: () => null }));
vi.mock("../src/ui/MailCalendarSwitch", () => ({ MailCalendarSwitch: () => null }));
vi.mock("../src/ui/LateStrip", () => ({ LateStrip: () => null }));
vi.mock("../src/ui/Skeleton", () => ({ SkeletonList: () => null }));
vi.mock("../src/ui/standalone-form", () => ({ readingAtConnectLine: () => "", readingAtConnectNow: () => null }));
vi.mock("../src/i18n/LocaleProvider", () => ({ useLocale: () => "en" }));
vi.mock("../src/ui/ErrorBoundary", () => ({ SurfaceBoundary: (p: { children: ReactNode }) => p.children }));
vi.mock("../src/ui/Icon", async () => {
  const React = await import("react");
  return { Icon: (p: { name: string }) => React.createElement("i", { "data-icon": p.name }) };
});
// The seed offer (#226) reaches the keystore, expo-secure-store and expo-modules-core (`__DEV__`).
vi.mock("../src/ui/SeedOfferCard", () => ({ useSeedOffer: () => ({ offer: { kind: "waiting" }, owner: null, facts: {} }) }));

const { mount } = await import("./_rendered-dom");
const { act } = await import("react");
const { default: OhboxScreen } = await import("../app/(tabs)/index");
const place = await import("../src/state/thread-place");
const { ringRadius, rowSquareRadius, squareRadius } = await import("../src/ui/MarkSquare");
const { MailRow } = await import("../src/ui/MailRow");
const { STRIP_END, STRIP_MORE, STRIP_SLOT, STRIP_START } = await import("../src/ui/reader-marks");

type El = HTMLElement & { __props?: Record<string, any> };
const rowOf = (mail: { id: string; memberIds?: string[]; marks?: ("unread" | "read" | "mine")[] }) => ({
  from: { name: "Ada", address: "ada@fake.test" }, subject: "Q3 plan", time: "10:00", snippet: "the plan", unread: false,
  earlier: [], ...mail,
});
const A = rowOf({ id: "a3", rowKey: "a", memberIds: ["a1", "a2", "a3"], marks: ["read", "mine", "read"] } as never);
const B = rowOf({ id: "b2", rowKey: "b", memberIds: ["b1", "b2"], marks: ["read", "read"] } as never);
const itemsA = [{ id: "a1", kind: "read", sender: "Ada" }, { id: "a2", kind: "mine", sender: "" }, { id: "a3", kind: "read", sender: "Ada" }] as const;
const itemsB = [{ id: "b1", kind: "read", sender: "Ben" }, { id: "b2", kind: "read", sender: "Ben" }] as const;

let screen: ReturnType<typeof mount> | null = null;
beforeEach(() => {
  refused.rows = [];
  motion.reduce = true;
  motion.steps = 0;
  place.resetThreadPlaceForTests();
  pan.configs = [];
  lists.fresh = [A, B];
  lists.opened = [];
  lists.messages = {};
});
afterEach(() => { screen?.unmount(); screen = null; });

const rowEl = (id: string): El => screen!.el.querySelector<El>(`[data-row="${id}"]`)!;
const squares = (id: string): El[] => [...rowEl(id).querySelectorAll<El>("[data-test^='strip-']")];
const ringed = (id: string): string[] =>
  squares(id).filter((s) => s.__props?.accessibilityState?.selected === true).map((s) => s.getAttribute("data-test")!.slice(6));
const marksShown = (id: string): boolean => rowEl(id).querySelector("[data-test='row-marks']") !== null;

it("keeps the mailbox visible and spoken beside a long sender address", () => {
  const address = "correspondence@very-long-sender-domain.example";
  const mailboxLabel = "Operations and customer support";
  const mailbox = { name: mailboxLabel, address: "support@example.test" };
  const mail = { ...A, place: "ohbox" as const, body: "", from: { name: "Ada Lovelace", address }, marks: undefined, mailboxLabel, mailbox };
  screen = mount(h(MailRow, { m: mail, onPress: () => undefined }));
  const button = screen.el.querySelector<El>("[data-rn='TapRow']")!;
  const text = (value: string) => [...button.querySelectorAll<El>("span")].find((el) => el.textContent === value);
  expect(button.__props?.accessibilityLabel).toContain(`Delivered to ${mailboxLabel}`);
  const badge = button.querySelector<El>("[data-test='mailbox-avatar-badge']");
  expect(badge?.textContent).toBe("O");
  expect((badge?.parentElement as El).__props?.accessibilityElementsHidden).toBe(true);
  expect(text(address)?.__props?.numberOfLines).toBe(1);
  expect(text(mailboxLabel)?.__props?.numberOfLines).toBe(1);
  expect((text(mailboxLabel)?.parentElement as El).__props?.style).toMatchObject({ maxWidth: "30%", flexShrink: 0 });
});

it("leaves the sender avatar alone when the row has no mailbox attribution", () => {
  screen = mount(h(MailRow, { m: { ...A, place: "ohbox", body: "" }, onPress: () => undefined }));
  expect(screen.el.querySelector("[data-test='mailbox-avatar-badge']")).toBeNull();
});

describe("the open conversation's row carries the reader's squares", () => {
  it("back from the reader, the row shows the strip ringed where the person stopped; the others keep their marks", () => {
    place.publishThreadPlace([...itemsA], "a2");
    screen = mount(h(OhboxScreen));
    expect(squares("a3").map((s) => s.getAttribute("data-test"))).toEqual(["strip-a1", "strip-a2", "strip-a3"]);
    expect(ringed("a3")).toEqual(["a2"]);
    expect(squares("a3")[1]!.__props?.accessibilityLabel, "each square says what the rail's says").toMatch(/2 of 3/);
    expect(marksShown("a3"), "the row's small marks give way to the strip").toBe(false);
    expect(squares("b2")).toEqual([]);
    expect(marksShown("b2")).toBe(true);
  });

  it("the ring follows the reader while it moves on", () => {
    place.publishThreadPlace([...itemsA], "a1");
    screen = mount(h(OhboxScreen));
    act(() => place.publishThreadPlace([...itemsA], "a3"));
    expect(ringed("a3")).toEqual(["a3"]);
  });

  it("a press with no reader mounted opens the row's own target and leaves the pressed member for it to land on", () => {
    place.publishThreadPlace([...itemsA], "a3");
    screen = mount(h(OhboxScreen));
    act(() => { squares("a3")[0]!.__props!.onPress(); });
    expect(lists.opened).toEqual(["a3-target"]);
    expect(place.threadPending()).toBe("a1");
  });

  it("a press with the reader mounted beside the list jumps it and opens nothing", () => {
    place.publishThreadPlace([...itemsA], "a3");
    const jumped: string[] = [];
    place.bindThreadJump((id) => { jumped.push(id); });
    screen = mount(h(OhboxScreen));
    act(() => { squares("a3")[1]!.__props!.onPress(); });
    expect(jumped).toEqual(["a2"]);
    expect(lists.opened).toEqual([]);
  });

  it("another conversation opened: the strip moves to its row", () => {
    place.publishThreadPlace([...itemsA], "a3");
    screen = mount(h(OhboxScreen));
    act(() => place.publishThreadPlace([...itemsB], "b1"));
    expect(squares("a3")).toEqual([]);
    expect(marksShown("a3")).toBe(true);
    expect(ringed("b2")).toEqual(["b1"]);
  });
});

describe("a finger held on a strip square shows its sheet under the row", () => {
  const dated = [
    { id: "a1", kind: "read", sender: "Ada", at: "2026-10-23T09:40:00Z", line: "the plan is in" },
    { id: "a2", kind: "mine", sender: "", at: "2026-10-24T08:12:00Z", line: "thanks, see you", file: true },
    { id: "a3", kind: "read", sender: "Ada", at: "2026-10-21T14:05:00Z", line: "one more thing" },
  ] as const;
  const sheet = (id: string): El | null => rowEl(id).querySelector<El>("[data-test='mark-sheet']");
  it("the hold says who, when and the first line, a clip for a file, under the strip; it presses nothing and goes after the finger", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-24T12:00:00Z"));
      place.publishThreadPlace([...dated], "a3");
      screen = mount(h(OhboxScreen));
      expect(squares("a3")[0]!.__props!.delayLongPress, "a hold is 380 ms").toBe(380);
      act(() => { squares("a3")[0]!.__props!.onLongPress(); });
      expect(sheet("a3")?.textContent, "who, a friendly date, the first line").toBe("Adayesterday 09:40the plan is in");
      expect(sheet("a3")!.querySelector("[data-icon='clip']"), "no file, no clip").toBeNull();
      const strip = rowEl("a3").querySelector<El>("[data-test='row-strip']")!;
      expect(!strip.contains(sheet("a3")) && (strip.compareDocumentPosition(sheet("a3")!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0, "under the strip, not on it").toBe(true);
      expect(lists.opened, "the hold pressed nothing").toEqual([]);
      act(() => { squares("a3")[0]!.__props!.onPressOut(); });
      act(() => { squares("a3")[1]!.__props!.onLongPress(); });
      expect(sheet("a3")?.textContent, "your own, today").toBe("youtoday 08:12thanks, see you");
      expect(sheet("a3")!.querySelector("[data-icon='clip']"), "the clip").not.toBeNull();
      act(() => { squares("a3")[1]!.__props!.onPressOut(); });
      act(() => { vi.advanceTimersByTime(1000); });
      expect(sheet("a3"), "it stays a moment after the finger").not.toBeNull();
      act(() => { vi.advanceTimersByTime(200); });
      expect(sheet("a3"), "then goes").toBeNull();
      act(() => { squares("a3")[2]!.__props!.onLongPress(); });
      expect(sheet("a3")?.textContent).toBe("AdaWed 21 Oct, 14:05one more thing");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a held sheet goes at once on a press of another square", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      place.publishThreadPlace([...dated], "a2");
      screen = mount(h(OhboxScreen));
      act(() => { squares("a3")[0]!.__props!.onLongPress(); squares("a3")[0]!.__props!.onPressOut(); });
      act(() => { vi.advanceTimersByTime(300); });
      act(() => { squares("a3")[2]!.__props!.onPressIn(); });
      expect(sheet("a3"), "the finger down on another square").toBeNull();
      act(() => { squares("a3")[0]!.__props!.onLongPress(); squares("a3")[0]!.__props!.onPressOut(); });
      act(() => { squares("a3")[2]!.__props!.onPress(); });
      expect(sheet("a3"), "the press").toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("paper's soft squares: the square 3 and the ring 7 on paper's 8, both square where the radius is 0", () => {
    place.publishThreadPlace([...itemsA], "a2");
    screen = mount(h(OhboxScreen));
    const ring = rowEl("a3").querySelector<El>("[data-test='ring-strip']")!;
    const face = squares("a3")[1]!.querySelector<El>("[data-rn='Animated']")!;
    expect([face.__props!.style.borderRadius, ring.__props!.style.borderRadius]).toEqual([3, 7]);
    expect([squareRadius(0), ringRadius(0)], "mono's 0").toEqual([0, 0]);
  });

  it("a closed row's own 8dp squares round in proportion: 2.4 on paper's 8, the outlined own one too, square at 0", () => {
    screen = mount(h(OhboxScreen));
    const own = [...rowEl("b2").querySelector<El>("[data-test='row-marks']")!.children] as El[];
    const mine = [...rowEl("a3").querySelector<El>("[data-test='row-marks']")!.children][1] as El;
    expect(own.map((s) => s.__props!.style.borderRadius)).toEqual([2.4, 2.4]);
    expect([mine.__props!.style.borderWidth, mine.__props!.style.borderRadius]).toEqual([1.5, 2.4]);
    expect(rowSquareRadius(0), "mono's 0").toBe(0);
  });
});

/** The world's reading row for `id`: the conversation as it stands, the reader rail's own source. */
type Member = { id: string; kind: "unread" | "read" | "mine" };
const conversation = (opened: string, members: readonly Member[]) => {
  const at = members.findIndex((x) => x.id === opened);
  const me = members[at]!;
  return {
    id: opened, unread: me.kind === "unread", ownMail: me.kind === "mine", from: { name: "Ada" },
    earlier: members.filter((x) => x.id !== opened).map((x) => ({
      id: x.id, seen: x.kind !== "unread", ...(x.kind === "mine" ? { mine: true } : {}),
      ...(members.indexOf(x) > at ? { later: true } : {}), sender: x.kind === "mine" ? "" : "Ada",
    })),
  };
};
/** What each strip square says it is, as the rail and the row's marks name it. */
const stripKinds = (id: string): string[] => squares(id).map((s) => {
  const said = String(s.__props?.accessibilityLabel ?? "");
  return /sent by you/.test(said) ? "mine" : /, unread$/.test(said) ? "unread" : "read";
});

describe("closed, the strip draws the conversation as it stands, not the reader's last picture", () => {
  const A1to3: Member[] = [{ id: "a1", kind: "read" }, { id: "a2", kind: "mine" }, { id: "a3", kind: "read" }];
  /** The reader showed a1..a3 and went (Back): no reader is mounted, the place stays. */
  const backFromTheReader = (): void => {
    lists.messages = { a3: conversation("a3", A1to3) };
    place.publishThreadPlace([...itemsA], "a2");
    screen = mount(h(OhboxScreen));
  };

  it("a reply that arrives while the reader is closed gains its square, unread", () => {
    backFromTheReader();
    expect(stripKinds("a3")).toEqual(["read", "mine", "read"]);
    const members: Member[] = [...A1to3, { id: "a4", kind: "unread" }];
    lists.messages = { a4: conversation("a4", members) };
    lists.fresh = [rowOf({ id: "a4", rowKey: "a", memberIds: ["a1", "a2", "a3", "a4"], marks: ["read", "mine", "read", "unread"], unread: true } as never), B];
    screen!.render(h(OhboxScreen));
    expect(squares("a4").map((s) => s.getAttribute("data-test"))).toEqual(["strip-a1", "strip-a2", "strip-a3", "strip-a4"]);
    expect(stripKinds("a4")).toEqual(["read", "mine", "read", "unread"]);
    expect(ringed("a4"), "the ring stays where the person stopped").toEqual(["a2"]);
  });

  it("a Mark unread while the reader is closed turns the square unread", () => {
    backFromTheReader();
    const members: Member[] = [{ id: "a1", kind: "unread" }, A1to3[1]!, A1to3[2]!];
    lists.messages = { a3: conversation("a3", members) };
    lists.fresh = [rowOf({ id: "a3", rowKey: "a", memberIds: ["a1", "a2", "a3"], marks: ["unread", "mine", "read"], unread: true } as never), B];
    screen!.render(h(OhboxScreen));
    expect(stripKinds("a3")).toEqual(["unread", "mine", "read"]);
  });

  it("the strip's squares are the row's live marks", () => {
    backFromTheReader();
    const members: Member[] = [{ id: "a1", kind: "unread" }, A1to3[1]!, A1to3[2]!, { id: "a4", kind: "unread" }];
    const row = rowOf({ id: "a4", rowKey: "a", memberIds: ["a1", "a2", "a3", "a4"], marks: ["unread", "mine", "read", "unread"], unread: true } as never) as { marks: string[] };
    lists.messages = { a4: conversation("a4", members) };
    lists.fresh = [row, B];
    screen!.render(h(OhboxScreen));
    expect(stripKinds("a4")).toEqual(row.marks);
  });

  it("a ringed message gone from the conversation rings nothing, and the strip never names it", () => {
    backFromTheReader();
    const members: Member[] = [A1to3[0]!, A1to3[2]!];
    lists.messages = { a3: conversation("a3", members) };
    lists.fresh = [rowOf({ id: "a3", rowKey: "a", memberIds: ["a1", "a3"], marks: ["read", "read"] } as never), B];
    screen!.render(h(OhboxScreen));
    expect(squares("a3").map((s) => s.getAttribute("data-test"))).toEqual(["strip-a1", "strip-a3"]);
    expect(ringed("a3")).toEqual([]);
  });

  it("a member's body and file landing while the row stays: the held sheet says the first line, with the clip", () => {
    const sheet = (id: string): El | null => rowEl(id).querySelector<El>("[data-test='mark-sheet']");
    backFromTheReader();
    const was = conversation("a3", A1to3);
    lists.messages = {
      a3: { ...was, earlier: was.earlier.map((x) => x.id === "a1" ? { ...x, body: "the landed first line", attachments: [{ inline: false }] } : x) },
    };
    act(() => place.publishThreadPlace([{ ...itemsA[0], line: "the landed first line", file: true }, itemsA[1], itemsA[2]], "a2"));
    act(() => { squares("a3")[0]!.__props!.onLongPress(); });
    expect(sheet("a3")?.textContent).toContain("the landed first line");
    expect(sheet("a3")!.querySelector("[data-icon='clip']"), "the clip").not.toBeNull();
  });
});

describe("a drag that starts on the strip never swipes the row", () => {
  const surfaceOf = (id: string): El =>
    [...rowEl(id).querySelectorAll<El>("[data-rn='Animated']")].find((e) => e.__props?.["data-pan"] !== undefined)!;
  const cfgOf = (id: string): Record<string, any> => pan.configs[Number(surfaceOf(id).__props!["data-pan"])]!;
  const claims = (id: string): boolean => cfgOf(id).onMoveShouldSetPanResponder({}, { dx: 80, dy: 0 }) as boolean;
  /** A touch down: the responder's capture pass from the root first, then the touch-start handlers from the target up. */
  const touchDown = (id: string, target: El): void => {
    expect(cfgOf(id).onStartShouldSetPanResponderCapture?.({}, {}) ?? false, "the row never takes the touch down").toBe(false);
    const surface = surfaceOf(id);
    for (let at: El | null = target; at && at !== surface; at = at.parentElement as El | null) at.__props?.onTouchStart?.({});
  };
  it("on the strip the row lets the drag go; on the row's text it swipes", () => {
    place.publishThreadPlace([...itemsA], "a3");
    screen = mount(h(OhboxScreen));
    touchDown("a3", rowEl("a3").querySelector<El>("[data-test='strip-a2']")!);
    expect(claims("a3"), "a drag that started on the strip swiped the row").toBe(false);
    touchDown("a3", rowEl("a3").querySelector<El>("[data-rn='TapRow']")!);
    expect(claims("a3"), "the control: a drag on the row swipes it").toBe(true);
  });
});

describe("a closed row's own squares are whole: the newest kept, the older counted as +N", () => {
  const kindsOf = (n: number): ("read" | "mine" | "unread")[] =>
    Array.from({ length: n }, (_, i) => (["read", "mine", "unread"] as const)[i % 3]!);
  const kindOf = (s: El): string => s.__props!.style.borderWidth ? "mine" : s.__props!.style.opacity === 1 ? "unread" : "read";
  const box = (): El => screen!.el.querySelector<El>("[data-test='row-marks']")!;
  /** The count beside the squares: the one text in the row that reads +N. */
  const countEl = (): Element | undefined => [...screen!.el.querySelectorAll("span")].find((s) => /^\+\d+$/.test(s.textContent ?? ""));
  /** The device's layout pass at `width` dp: the line, then the squares' box beside the count (7dp a character, 4dp gap). */
  const layOut = (width: number): number => {
    act(() => { (box().parentElement as El).__props?.onLayout?.({ nativeEvent: { layout: { width } } }); });
    let room = width;
    for (let pass = 0; pass < 4; pass++) {
      const more = countEl()?.textContent ?? "";
      room = more === "" ? width : width - 4 - 7 * more.length;
      act(() => { box().__props!.onLayout({ nativeEvent: { layout: { width: room } } }); });
    }
    return room;
  };
  const readOut = (n: number, width: number) => {
    const room = layOut(width);
    const shown = ([...box().children] as El[]).map(kindOf);
    const more = countEl()?.textContent ?? "";
    return { room, shown, more, hidden: more === "" ? 0 : Number(more.slice(1)), line: box().parentElement as El };
  };
  const mountRow = (n: number): void => {
    screen = mount(h(MailRow, { m: rowOf({ id: "x", marks: kindsOf(n) }) as never, onPress: () => undefined }));
  };

  // The two-pane list's column, then a narrow phone held upright.
  for (const width of [245, 330]) {
    for (const n of [7, 30, 100]) {
      it(`${n} messages in a ${width}dp line`, () => {
        mountRow(n);
        const r = readOut(n, width);
        expect(r.shown.length * 11 - 3, "no square drawn in part").toBeLessThanOrEqual(r.room);
        expect(r.shown.length + r.hidden, "the squares and the count say every message").toBe(n);
        expect(r.shown, "the newest are the ones kept").toEqual(kindsOf(n).slice(n - r.shown.length));
        const allFit = n * 11 - 3 <= width;
        expect(r.more === "", "a count only where the squares do not all fit").toBe(allFit);
        if (!allFit) {
          expect(countEl()!.compareDocumentPosition(box()) & Node.DOCUMENT_POSITION_FOLLOWING, "the count stands at the line's start").toBeTruthy();
          expect(r.shown.length, "it takes no more room than it needs").toBe(Math.floor((r.room + 3) / 11));
          expect(r.line.__props!.style.height, "the count does not grow the row").toBe(8);
          const count = (countEl() as El).__props!;
          expect([count.variant, count.style?.lineHeight], "the count is a caption on the phone's type step, no leading of its own").toEqual(["caption", undefined]);
        }
      });
    }
  }

  it("a wider list drops the count, a narrower one brings it back", () => {
    mountRow(100);
    expect(readOut(100, 245).hidden).toBeGreaterThan(0);
    const wide = readOut(100, 1200);
    expect([wide.more, wide.shown.length]).toEqual(["", 100]);
    const back = readOut(100, 245);
    expect(back.shown.length + back.hidden).toBe(100);
    expect(back.hidden).toBeGreaterThan(0);
  });
});

/**
 * A STRIP LONGER THAN ITS ROW (owner 2026-10-26, the taper demo): no scroll; a window over the
 * conversation follows the ring, every square whole or not drawn, "+N" at each edge that hides
 * squares counting them, the squares at such an edge tapered (35, 55, 75 %), the ringed one whole.
 */
describe("a strip longer than its row stands a window that follows the ring", () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i + 1}`, kind: "read" as const, sender: "Ada" }));
  const row = (n: number, here: string) =>
    h(MailRow, { m: rowOf({ id: `c${n}` }) as never, onPress: () => undefined, strip: { items: items(n), here, onPress: () => undefined } });
  const open = (n: number, here: string, room: number | null): void => {
    screen = mount(row(n, here));
    if (room !== null) act(() => { screen!.el.querySelector<El>("[data-test='row-strip']")!.__props!.onLayout({ nativeEvent: { layout: { width: room } } }); });
  };
  const count = (side: "old" | "new"): number => {
    const el = screen!.el.querySelector<El>(`[data-test='more-${side}']`);
    return el ? Number((el.textContent ?? "").replace(/^\+/, "")) : 0;
  };
  /** Each square's slot width and its face's size, in order. */
  const line = () => [...screen!.el.querySelectorAll<El>("[data-test^='strip-']")].map((s) => ({
    slot: Number(s.__props!.style.width),
    face: Number(s.querySelector<El>("[data-rn='Animated']")!.__props!.style.width),
  }));

  for (const room of [330, 245])
    it(`40 messages in a ${room}dp row: at every place of the ring the squares fit whole, the counts are exact`, () => {
      open(40, "c1", room);
      const starts = new Set<number>();
      for (const at of [1, 5, 14, 20, 27, 36, 40]) {
        screen!.render(row(40, `c${at}`));
        const l = line();
        const shown = l.map((x, i) => (x.slot > 0 ? i : -1)).filter((i) => i >= 0);
        const old = count("old");
        const nw = count("new");
        expect(l.reduce((t, x) => t + x.slot, 0) + (old > 0 ? STRIP_MORE : 0) + (nw > 0 ? STRIP_MORE : 0), `ring on ${at}: within the row`)
          .toBeLessThanOrEqual(room - STRIP_START - STRIP_END);
        expect(l[at - 1], `ring on ${at}: whole, at full size`).toEqual({ slot: STRIP_SLOT, face: 10 });
        expect(shown, "one unbroken run").toEqual(shown.map((_, k) => shown[0]! + k));
        expect([old, nw], `ring on ${at}: +N counts exactly what each edge hides`).toEqual([shown[0], 40 - 1 - shown.at(-1)!]);
        if (old > 0) expect(l.slice(shown[0], shown[0]! + 3), "the old edge tapers").toEqual([{ slot: 7, face: 3.5 }, { slot: 11, face: 5.5 }, { slot: 15, face: 7.5 }]);
        if (nw > 0) expect(l.slice(shown.at(-1)! - 2, shown.at(-1)! + 1).map((x) => x.slot), "the new edge tapers").toEqual([15, 11, 7]);
        if (old === 0) expect(l[0], "the start: the first whole").toEqual({ slot: STRIP_SLOT, face: 10 });
        starts.add(shown[0]!);
      }
      expect(starts.size, "the window follows the ring").toBeGreaterThan(2);
    });

  it("one ring, at the ringed square's rest place: a step mid-conversation leaves it standing", () => {
    open(40, "c20", 330);
    const ring = () => screen!.el.querySelector<El>("[data-test='ring-strip']")?.__props?.style;
    const rest = (i: number): number => {
      const l = line();
      return STRIP_START + (count("old") > 0 ? STRIP_MORE : 0) + l.slice(0, i).reduce((t, x) => t + x.slot, 0) + l[i]!.slot / 2 - 9;
    };
    const mid = ring()?.left;
    expect([mid, ring()?.top], "on the ringed square").toEqual([rest(19), 1]);
    screen!.render(row(40, "c21"));
    expect(ring()!.left, "a step mid-conversation: the squares move, the ring stands").toBe(mid);
    expect(ring()!.left).toBe(rest(20));
    screen!.render(row(40, "c1"));
    expect(ring()!.left, "at the start it moves with its square").toBe(rest(0));
    const own = [...screen!.el.querySelectorAll<El>("[data-test^='strip-c']")].map((s) => s.querySelector<El>("[data-rn='View']")!.__props!.style.borderWidth ?? 0);
    expect(own, "no square wears a ring of its own").toEqual(Array(40).fill(0));
  });

  it("the old edge's +N starts where a first square's face does, at the row's text (owner 2026-10-26)", () => {
    open(6, "c2", 330);
    const first = line()[0]!;
    const faceAt = STRIP_START + (first.slot - first.face) / 2;
    screen!.unmount();
    open(40, "c20", 330);
    const old = screen!.el.querySelector<El>("[data-test='more-old']")!.__props!.style;
    const nw = screen!.el.querySelector<El>("[data-test='more-new']")!.__props!.style;
    expect([STRIP_START + (old.paddingLeft ?? 0), old.width], "+N's text start, its slot").toEqual([faceAt, STRIP_MORE]);
    expect([nw.paddingLeft ?? 0, nw.paddingRight ?? 0], "the new edge's count ends at the line's end").toEqual([0, 0]);
  });

  it("a short conversation, or a row not laid out yet: every square whole, no count", () => {
    open(6, "c2", 330);
    expect([line().every((x) => x.slot === STRIP_SLOT && x.face === 10), count("old"), count("new")]).toEqual([true, 0, 0]);
    screen!.unmount();
    open(40, "c2", null);
    expect([line().every((x) => x.slot === STRIP_SLOT), count("old"), count("new")]).toEqual([true, 0, 0]);
  });

  it("a step of the window moves as motion; under reduced motion it lands at once", () => {
    motion.reduce = false;
    open(40, "c20", 330);
    const before = motion.steps;
    screen!.render(row(40, "c21"));
    expect(motion.steps, "a step is laid out as motion").toBe(before + 1);
    screen!.render(row(40, "c21"));
    expect(motion.steps, "nothing moved, nothing asked").toBe(before + 1);
    motion.reduce = true;
    screen!.render(row(40, "c22"));
    expect(motion.steps, "reduced motion: at once").toBe(before + 1);
  });
});

it("shows the refusal and its two answers at the affected letter", () => {
  refused.rows = [{ id: "row", key: "intent", at: 1, attempts: 1, retryable: false, superseded: false,
    refusedCode: "policy", error: { code: "policy", message: "This folder is read-only.", status: 422 },
    mutation: { kind: "move", messageId: "affected", folder: "Archive" } }];
  screen = mount(h(MailRow, { m: { ...A, memberIds: ["affected"] } as never, onPress: () => undefined }));
  expect(screen.el.textContent).toContain("This folder is read-only.");
  expect(Array.from(screen.el.querySelectorAll("button")).map(b => b.textContent)).toEqual(["Try again", "Discard"]);
  expect(screen.el.querySelector("[data-rn='TapRow'] button")).toBeNull();
});
