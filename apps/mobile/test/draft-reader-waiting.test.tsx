/** @vitest-environment jsdom */
/**
 * A SEND WAITING TO GO, OPENED FROM DRAFTS: the card says it waits, offers Cancel send and no Edit,
 * asks before a Discard that cancels it, and says a Cancel that came too late or went unanswered in
 * the row. Rendered through React DOM with the world and the screen primitives stood in.
 */
import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorldDraft, QueuedChange } from "../src/state/live";

vi.mock("react-native", async () => ({
  ...(await import("./_rendered-dom")).rnDom,
  AccessibilityInfo: { announceForAccessibility: () => undefined },
  BackHandler: { addEventListener: () => ({ remove: () => undefined }) },
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }) }));
vi.mock("../src/ui/more-move", () => ({ YieldToMore: ({ children }: { children: ReactNode }) => children }));
vi.mock("../src/theme", () => ({
  useTheme: () => ({ c: new Proxy({}, { get: () => "#000" }), radius: new Proxy({}, { get: () => 8 }), lift: () => ({}), reduceMotion: true }),
}));
vi.mock("../src/ui/MailCalendarSwitch", () => ({ MailCalendarSwitch: () => null }));
vi.mock("../src/ui/MailPlaceDock", () => ({ MailPlaceDock: ({ children }: { children: ReactNode }) => children }));
vi.mock("../src/ui/Icon", () => ({ Icon: () => null }));
vi.mock("../src/ui/base", () => {
  const box = (p: { children?: ReactNode }) => createElement("div", null, p.children);
  return {
    Screen: box, Scroller: box, Panel: box, Rule: () => null, TapRow: box, Tail: box,
    Empty: (p: { title: string; hint: string }) => createElement("span", { "data-txt": "" }, p.hint),
    Txt: (p: { children?: ReactNode }) => createElement("span", { "data-txt": "" }, p.children),
    Button: (p: { label: string; disabled?: boolean; onPress: () => void }) =>
      createElement("div", { "data-button": p.label, onClick: p.disabled ? undefined : p.onPress }),
  };
});
vi.mock("../src/ui/chrome", () => ({ DetailBar: () => null }));
vi.mock("../src/ui/BodyPages", () => ({ BodyPages: (p: { text: string }) => createElement("span", null, p.text) }));
const nav = vi.hoisted(() => ({ focused: true, pushed: [] as unknown[] }));
vi.mock("expo-router", () => ({ router: { push: (p: unknown) => nav.pushed.push(p) }, useIsFocused: () => nav.focused }));
vi.mock("../src/net/network-door", () => ({ useNetworkNow: () => "offline" }));
/* The Drafts list's own frame, stood in: the screen under test is the list's sentence. */
vi.mock("../src/state/pull", () => ({ usePullToSync: () => undefined }));
vi.mock("../src/ui/Gated", () => ({ Gated: (p: { children?: ReactNode }) => p.children }));
vi.mock("../src/ui/ErrorBoundary", () => ({ SurfaceBoundary: (p: { children?: ReactNode }) => p.children }));
vi.mock("../src/i18n/LocaleProvider", () => ({ useLocale: () => "en" }));
vi.mock("../src/ui/Skeleton", () => ({ SkeletonList: () => null }));
vi.mock("../src/ui/list-detail", () => ({
  useListDetail: () => ({ open: null, openRow: () => undefined, close: () => undefined }),
  ListDetail: (p: { list: ReactNode }) => p.list,
}));

const said: string[] = [];
const world = {
  drafts: [] as WorldDraft[],
  queued: [] as QueuedChange[],
  discardedDraftSubject: () => "A waiting draft",
  standalone: true,
  boot: { settled: true, syncFailure: null },
  sendSettlement: () => ({ accepted: false, rearmed: false, draftId: null, failure: null }),
  sendOutcome: () => "pending",
  actions: {
    retryQueued: vi.fn(async (_id: string) => null),
    discardQueued: vi.fn(async (_key: string) => "withdrawn"),
    cancelWaitingSend: vi.fn(async (_key: string) => ({ said: "withdrawn", kept: null as string | null })),
    draftDiscard: vi.fn(async (_id: string) => "discarded" as string),
  },
};
vi.mock("../src/state/world", () => ({
  useWorld: () => world,
  useWorldToast: () => ({ say: (r: { say: string }) => said.push(r.say) }),
}));

const { mount } = await import("./_rendered-dom");
const { DraftReader } = await import("../src/ui/DraftReader");
const { Copy } = await import("../src/copy");
const { default: DraftsScreen } = await import("../app/drafts/index");

const waitingRow = (rowless = false): WorldDraft => ({
  id: rowless ? "q-1" : "d-1", subject: "Offline", to: "Bo", preview: "Written on a train.", when: "09:00",
  state: "waiting", heldSays: null, bodyKnown: true, body: "Written on a train.", repliesHere: false,
  inReplyToMessageId: null, failure: null, filesNotKept: null, edit: null, waiting: { key: "k-1", wire: false, rowless },
});

const settle = async () => { for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve(); }); };
const texts = (el: HTMLElement) => [...el.querySelectorAll("[data-txt]")].map((n) => n.textContent);
const press = async (el: HTMLElement, label: string) => {
  const b = el.querySelector<HTMLElement>(`[data-button="${label}"]`);
  if (b === null) throw new Error(`no ${label} button`);
  act(() => b.click());
  await settle();
};

afterEach(() => { world.queued = []; said.length = 0; nav.focused = true; nav.pushed.length = 0; world.standalone = true; vi.clearAllMocks(); });

describe("DraftReader over a waiting send", () => {
  it("says it waits for the network, offers Cancel send, and no Edit", () => {
    world.drafts = [waitingRow()];
    const { el, unmount } = mount(createElement(DraftReader, { id: "d-1" }));
    expect(texts(el)).toEqual(expect.arrayContaining([Copy.draftsWaiting, Copy.replyQueuedOffline]));
    expect(el.querySelector(`[data-button="${Copy.cancelSend}"]`), "no Cancel send on a waiting send").not.toBeNull();
    expect(el.querySelector(`[data-button="${Copy.draftsEdit}"]`), "a waiting send offered Edit").toBeNull();
    expect(texts(el), "a waiting send was called a draft this phone cannot edit").not.toContain(Copy.draftsEditNote);
    unmount();
  });

  it("Discard asks about the send it cancels", async () => {
    world.drafts = [waitingRow()];
    const { el, unmount } = mount(createElement(DraftReader, { id: "d-1" }));
    await press(el, Copy.draftsDiscard);
    expect(texts(el)).toContain(Copy.draftsDiscardWaitingWhat);
    unmount();
  });

  it("Cancel send withdraws it and says the message is in Drafts; a send with no row closes the card", async () => {
    world.drafts = [waitingRow(true)];
    const onClose = vi.fn();
    const { el, unmount } = mount(createElement(DraftReader, { id: "q-1", onClose }));
    world.actions.cancelWaitingSend.mockResolvedValueOnce({ said: "withdrawn", kept: "kept" });
    await press(el, Copy.cancelSend);
    expect(world.actions.cancelWaitingSend).toHaveBeenCalledWith("k-1");
    expect(said).toEqual(["sendCancelledInDrafts"]);
    expect(onClose, "the card stayed over a row that is gone").toHaveBeenCalledTimes(1);
    unmount();
  });

  it("a Cancel too late, or a Discard nobody answered, is said in the row", async () => {
    world.drafts = [waitingRow()];
    const onClose = vi.fn();
    const { el, unmount } = mount(createElement(DraftReader, { id: "d-1", onClose }));
    world.actions.cancelWaitingSend.mockResolvedValueOnce({ said: "on_the_wire", kept: null });
    await press(el, Copy.cancelSend);
    expect(texts(el)).toContain(Copy.replyAlreadySent);
    world.actions.draftDiscard.mockResolvedValueOnce("cancelUnknown");
    await press(el, Copy.draftsDiscard);
    await press(el, Copy.draftsDiscardConfirm);
    expect(texts(el)).toContain(Copy.replyCancelUnreachable);
    expect([said, onClose.mock.calls.length], "a refusal was toasted or closed the card").toEqual([[], 0]);
    unmount();
  });

  it("a send with no row whose Cancel went unanswered closes the card and says so, with the words kept or not", async () => {
    for (const [kept, say] of [["kept", "replyCancelUnreachableKept"], ["notKept", null]] as const) {
      world.drafts = [waitingRow(true)];
      const onClose = vi.fn();
      const { el, unmount } = mount(createElement(DraftReader, { id: "q-1", onClose }));
      world.actions.cancelWaitingSend.mockResolvedValueOnce({ said: "unknown", kept });
      await press(el, Copy.cancelSend);
      // A refused keep is said by the action itself; the card adds nothing.
      expect([said.splice(0), onClose.mock.calls.length]).toEqual([say === null ? [] : [say], 1]);
      unmount();
    }
  });

  it("a withdrawn send whose words were not kept never says they are in Drafts", async () => {
    world.drafts = [waitingRow(true)];
    const onClose = vi.fn();
    const { el, unmount } = mount(createElement(DraftReader, { id: "q-1", onClose }));
    world.actions.cancelWaitingSend.mockResolvedValueOnce({ said: "withdrawn", kept: "notKept" });
    await press(el, Copy.cancelSend);
    expect([said, onClose.mock.calls.length]).toEqual([[], 1]);
    unmount();
  });

  it("a Discard nobody answered over a send with no row closes the card and says the Cancel is owed", async () => {
    world.drafts = [waitingRow(true)];
    const onClose = vi.fn();
    const { el, unmount } = mount(createElement(DraftReader, { id: "q-1", onClose }));
    world.actions.draftDiscard.mockResolvedValueOnce("cancelUnknown");
    await press(el, Copy.draftsDiscard);
    await press(el, Copy.draftsDiscardConfirm);
    expect([said, onClose.mock.calls.length]).toEqual([["replyCancelUnreachable"], 1]);
    unmount();
  });
});

describe("DraftReader after its Edit sent the draft", () => {
  const editable = (): WorldDraft => ({
    ...waitingRow(), state: "open", waiting: null,
    edit: { to: "Bo", cc: "", bcc: "", subject: "Offline", mailboxId: "mb-1", forwardOf: null, forwardParts: null, revision: null },
  });

  it("leaves once its screen is shown again, never while the composer stands over it", async () => {
    world.drafts = [editable()];
    const onClose = vi.fn();
    const m = mount(createElement(DraftReader, { id: "d-1", onClose }));
    await press(m.el, Copy.draftsEdit);
    expect(nav.pushed).toEqual([{ pathname: "/compose", params: { draft: "d-1" } }]);
    // The composer is over the card and its send takes the row out of Drafts.
    nav.focused = false;
    world.drafts = [];
    m.render(createElement(DraftReader, { id: "d-1", onClose }));
    expect(onClose, "the card closed under the composer").not.toHaveBeenCalled();
    // The composer closes: the card is shown again over a row that left with the send.
    nav.focused = true;
    m.render(createElement(DraftReader, { id: "d-1", onClose }));
    expect(onClose, "the card stayed on a draft that was sent").toHaveBeenCalledTimes(1);
    m.unmount();
  });

  it("the control: a row that left without an Edit from here keeps its sentence", () => {
    world.drafts = [editable()];
    const onClose = vi.fn();
    const m = mount(createElement(DraftReader, { id: "d-1", onClose }));
    world.drafts = [];
    m.render(createElement(DraftReader, { id: "d-1", onClose }));
    expect(texts(m.el)).toEqual([Copy.draftsRowGone]);
    expect(onClose).not.toHaveBeenCalled();
    m.unmount();
  });
});

describe("Drafts on a phone that is its own mailbox's only app", () => {
  const held = (): WorldDraft => ({
    ...waitingRow(), state: "held", heldSays: "notInSent", waiting: null, edit: null,
  });

  it("a send nobody confirmed points to what this card can do, not to a web or desktop app", () => {
    world.drafts = [held()];
    const { el, unmount } = mount(createElement(DraftReader, { id: "d-1" }));
    expect(texts(el)).toContain(Copy.draftsEditNoteHeldHere);
    expect(texts(el), "pointed to an app this phone does not have").not.toContain(Copy.draftsEditNote);
    expect(el.querySelector(`[data-button="${Copy.draftsSendAgain}"]`), "the act the note names").not.toBeNull();
    unmount();
  });

  it("a draft this phone cannot take whole says it can be discarded here", () => {
    world.drafts = [{ ...held(), state: "open", heldSays: null }];
    const { el, unmount } = mount(createElement(DraftReader, { id: "d-1" }));
    expect(texts(el)).toContain(Copy.draftsEditNoteHere);
    unmount();
  });

  it("CONTROL: a paired phone still names the web and the desktop", () => {
    world.standalone = false;
    world.drafts = [held()];
    const { el, unmount } = mount(createElement(DraftReader, { id: "d-1" }));
    expect(texts(el)).toContain(Copy.draftsEditNote);
    unmount();
  });

  it("a draft whose schedule ended unsent says its files were not kept, in the list (the web's note)", () => {
    world.standalone = false;
    world.drafts = [{ ...held(), state: "open", heldSays: null, filesNotKept: 2 }, { ...held(), id: "d-2", state: "open", heldSays: null }];
    const list = mount(createElement(DraftsScreen));
    expect(texts(list.el).filter((t) => t === Copy.draftsFilesNotKept(2)), "one row, one note").toHaveLength(1);
    expect(Copy.draftsFilesNotKept(1)).toBe("Its file was not kept. Attach it again before you send.");
    list.unmount();
  });

  it("an empty Drafts says where a standalone phone keeps them, and the account sentence only where there is one", () => {
    world.drafts = [];
    const here = mount(createElement(DraftsScreen));
    expect(texts(here.el)).toContain(Copy.draftsEmptyHintHere);
    expect(texts(here.el), "a standalone phone was told about an account and other devices").not.toContain(Copy.draftsEmptyHint);
    here.unmount();
    world.standalone = false;
    const paired = mount(createElement(DraftsScreen));
    expect(texts(paired.el)).toContain(Copy.draftsEmptyHint);
    paired.unmount();
  });
});


it("keeps a queued discard in Drafts and in its reader after its optimistic row disappears", async () => {
  world.drafts = [];
  world.queued = [{ id: "queued-row", key: "original-key", mutation: { kind: "draft_discard", draftId: "d-1" } }];
  for (const surface of [createElement(DraftsScreen), createElement(DraftReader, { id: "d-1" })]) {
    const view = mount(surface);
    try {
      expect(texts(view.el)).toContain("A waiting draft");
      expect(texts(view.el)).toContain(Copy.draftsDiscardQueued);
      expect(texts(view.el)).not.toContain(Copy.draftsRowGone);
      await act(async () => view.el.querySelector<HTMLElement>(`[data-button="${Copy.unsavedRetry}"]`)!.click());
      await act(async () => view.el.querySelector<HTMLElement>(`[data-button="${Copy.unsavedDiscard}"]`)!.click());
    } finally { view.unmount(); }
  }
  expect(world.actions.retryQueued.mock.calls).toEqual([["queued-row"], ["queued-row"]]);
  expect(world.actions.discardQueued.mock.calls).toEqual([["original-key"], ["original-key"]]);
});
