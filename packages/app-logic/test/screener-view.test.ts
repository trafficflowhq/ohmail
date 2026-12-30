/** @vitest-environment jsdom */
import type { ScreenerSenderDTO } from "@ohmail/wire";
import { act, renderHook } from "@testing-library/react";
import { createElement, useState, type PropsWithChildren } from "react";
import { ConsentContext, useConsentState } from "@ohmail/app-logic/consent";
import { describe, expect, it, vi } from "vitest";
import { SHARED_PROVIDER_DOMAINS } from "@trafficflow/core/rule-order";
import {
  activeFilterOf,
  DECISION_KEY,
  filterChoices,
  filterCounts,
  isSharedDomain,
  nextAfterDecision,
  NO_RUN,
  pickedKeys,
  screenerKeys,
  suggestionWords,
  useScreenerView,
  type DecisionDestination,
  type KeySegment,
  type ScreenerKeyWords,
  type ScreenerModelInput,
  type ScreenerState,
  type ScreenerViewInput,
} from "@ohmail/app-logic/screener";

/**
 * THE SCREENER'S VIEW over a model double that records every call: a decision leaves once through the model's one
 * `decide` and opens the next sender below, a refused one stays put, Mark all spam asks before anything moves, and
 * selecting a sender asks the model for nothing.
 */

const sender = (id: string, over: Partial<ScreenerSenderDTO> = {}): ScreenerSenderDTO =>
  ({
    id,
    segment: "waiting",
    from: { name: id.toUpperCase(), address: `${id}@${id}.example` },
    initial: id[0]!.toUpperCase(),
    time: "2026-11-10T09:00:00.000Z",
    scope: "sender",
    derived: true,
    ai: null,
    held: [],
    ...over,
  }) as unknown as ScreenerSenderDTO;
const suggesting = (id: string, dest: string) => sender(id, { ai: { dest, reason: "r" } as never });

interface Calls {
  decide: { id: string; dest: DecisionDestination; read: boolean; scope: string }[];
  /** The unsubscribe grant each decision carried: `[]` files without one, undefined leaves it to the server. */
  granted: (readonly string[] | undefined)[];
  allSpam: string[][];
  applied: number;
}

const fresh = (): Calls => ({ decide: [], granted: [], allSpam: [], applied: 0 });

function model(calls: Calls, over: Partial<ScreenerState> = {}): ScreenerState {
  return {
    waiting: [],
    screenedOut: [],
    spam: [],
    decided: [],
    suggestedCount: 0,
    role: { mode: "organizer", name: null, reason: null, oauthOnly: false },
    isExiting: () => false,
    decide: (s: ScreenerSenderDTO, dest: DecisionDestination, opts: { read: boolean; scope: string }) => {
      calls.decide.push({ id: s.id, dest, read: opts.read, scope: opts.scope });
      calls.granted.push((opts as { unsubscribeIds?: readonly string[] }).unsubscribeIds);
    },
    markAllSpam: (_scopeOf: unknown, only?: (s: ScreenerSenderDTO) => boolean) => {
      const state = current!;
      calls.allSpam.push(state.waiting.filter((w) => only?.(w) ?? true).map((w) => w.id));
    },
    applyAll: () => {
      calls.applied += 1;
    },
    ...over,
  } as unknown as ScreenerState;
}
let current: ScreenerState | null = null;

const WORDS: ScreenerKeyWords = {
  next: "next",
  prev: "prev",
  accept: "accept",
  applyAll: "apply all",
  card: "card",
  segPrev: "section before",
  segNext: "section after",
  undo: "undo",
  close: "close",
  file: { ohbox: "file o", reads: "file r", receipts: "file c", screened: "file n", spam: "file x" },
  fileRead: { ohbox: "read o", reads: "read r", receipts: "read c", screened: "read n", spam: "read x" },
};

function ConsentFixture({ children }: PropsWithChildren) {
  const row = useConsentState(false, null, "none");
  return createElement(ConsentContext.Provider, { value: row }, children);
}

function view(state: ScreenerState, over: Partial<ScreenerViewInput> = {}) {
  current = state;
  const said = { went: [] as KeySegment[], undone: 0 };
  let selected: string | null = over.selected ?? null;
  const hook = renderHook(
    (props: { state: ScreenerState; selected: string | null }) => {
      const [open, setOpen] = useState(false);
      return useScreenerView({
        state: props.state,
        segment: "waiting",
        select: (id) => {
          selected = id;
        },
        go: (s) => said.went.push(s),
        undo: () => {
          said.undone += 1;
          return true;
        },
        words: WORDS,
        oneColumn: false,
        reader: { open, setOpen },
        ...over,
        selected: props.selected,
      });
    },
    { initialProps: { state, selected }, wrapper: ConsentFixture },
  );
  const again = () => hook.rerender({ state: current!, selected });
  /* The selection lives above the view; each step is drawn again with what it chose. */
  again();
  return {
    hook,
    said,
    selected: () => selected,
    again,
    key: (chord: string) => keyOf(hook.result.current.keys, chord),
  };
}

function keyOf(keys: ReturnType<typeof screenerKeys>, chord: string) {
  const k = keys.find((b) => b.chord === chord);
  if (!k) throw new Error(`no key ${chord}`);
  return k;
}
const press = (k: ReturnType<typeof keyOf>, shift = false) =>
  act(() => k.run(new KeyboardEvent("keydown", { shiftKey: shift })));

describe("who is open after a decision", () => {
  it("the sender below, else the nearest above, never a decided one, never the top", () => {
    const open = (id: string) => id !== "d";
    expect(nextAfterDecision(["a", "b", "c"], "b", open)).toBe("c");
    expect(nextAfterDecision(["a", "b", "c"], "c", open)).toBe("b");
    expect(nextAfterDecision(["a", "b", "c", "d"], "c", open)).toBe("b");
    expect(nextAfterDecision(["a"], "a", open)).toBeNull();
  });
});

describe("the filter", () => {
  it("counts the queue by suggestion, leaving out rows sliding away; an emptied group lets go", () => {
    const rows = [
      suggesting("a", "reads"),
      suggesting("b", "reads"),
      sender("c"),
      suggesting("d", "screener"),
    ];
    const counts = filterCounts(rows, (id) => id === "b");
    expect(counts).toMatchObject({ reads: 1, none: 2, ohbox: 0 });
    expect(activeFilterOf("reads", counts)).toBe("reads");
    expect(activeFilterOf("spam", counts)).toBeNull();
    expect(filterChoices(counts)).toEqual(["reads", "none"]);
    expect(filterChoices(filterCounts([sender("x")], () => false))).toEqual([]);
  });
});

describe("the keys", () => {
  const input = (over: Partial<Parameters<typeof screenerKeys>[0]> = {}) => ({
    words: WORDS,
    segment: "waiting" as KeySegment,
    step: { down: () => {}, up: () => {} },
    decidable: true,
    decide: () => {},
    suggested: null,
    applyAll: null,
    card: () => {},
    go: () => {},
    undo: () => {},
    escape: null,
    ...over,
  });

  it("are exactly the Screener's table: Shift only on the three that let a sender in", () => {
    const chords = screenerKeys(input())
      .map((k) => k.chord)
      .sort();
    expect(chords).toEqual(
      [
        "j",
        "k",
        "Escape",
        "Enter",
        "shift+a",
        "s",
        "[",
        "]",
        "z",
        "o",
        "shift+o",
        "shift+r",
        "shift+c",
        "s r",
        "s c",
        "n",
        "s x",
      ].sort(),
    );
    expect(Object.values(DECISION_KEY)).toEqual(["o", "r", "c", "n", "x"]);
  });

  it("s and a letter files in the sections that keep senders for every place, o and n too", () => {
    const decided: string[] = [];
    const kept = screenerKeys(input({ segment: "screened", decide: (d) => decided.push(d) }));
    for (const chord of ["s o", "s r", "s c", "s x"]) keyOf(kept, chord).run({} as KeyboardEvent);
    expect(decided).toEqual(["ohbox", "reads", "receipts", "spam"]);
    expect(keyOf(kept, "s n").disabled).toBe(true);
  });

  it("with senders ticked every suggestion at once rests, and without it works", () => {
    const all = screenerKeys(input({ applyAll: () => {} }));
    const ticked = pickedKeys(all, { words: input({}).words, may: () => true, decide: () => {} });
    expect([keyOf(all, "shift+a").disabled, keyOf(ticked, "shift+a").disabled]).toEqual([false, true]);
  });

  it("Enter and Shift+a are inert without a real suggestion; Enter on a focused button is the button's", () => {
    const decided: string[] = [];
    const none = screenerKeys(input({ decide: (d) => decided.push(d) }));
    expect(keyOf(none, "Enter").disabled).toBe(true);
    expect(keyOf(none, "shift+a").disabled).toBe(true);
    const some = screenerKeys(
      input({ suggested: "reads", applyAll: () => {}, decide: (d) => decided.push(d) }),
    );
    expect(keyOf(some, "Enter").disabled).toBe(false);
    expect(keyOf(some, "shift+a").disabled).toBe(false);
    const button = document.createElement("button");
    expect(keyOf(some, "Enter").when?.({ target: button } as unknown as KeyboardEvent)).toBe(false);
    keyOf(some, "Enter").run(new KeyboardEvent("keydown"));
    expect(decided).toEqual(["reads"]);
    const elsewhere = screenerKeys(input({ segment: "spam", applyAll: () => {} }));
    expect(keyOf(elsewhere, "shift+a").disabled).toBe(true);
  });

  it("[ and ] walk the sections without wrapping", () => {
    const went: string[] = [];
    const first = screenerKeys(input({ go: (s) => went.push(s) }));
    expect(keyOf(first, "[").disabled).toBe(true);
    keyOf(first, "]").run(new KeyboardEvent("keydown"));
    const last = screenerKeys(input({ segment: "spam", go: (s) => went.push(s) }));
    expect(keyOf(last, "]").disabled).toBe(true);
    keyOf(last, "[").run(new KeyboardEvent("keydown"));
    expect(went).toEqual(["screened", "screened"]);
  });
});

describe("the view over the model", () => {
  it("a decision leaves once through the model and opens the next undecided sender below", () => {
    const calls = fresh();
    const v = view(model(calls, { waiting: [sender("a"), sender("b"), sender("c")] }), { selected: "b" });
    expect(v.hook.result.current.openId).toBe("b");
    press(v.key("o"));
    expect(calls.decide).toEqual([{ id: "b", dest: "ohbox", read: false, scope: "sender" }]);
    expect(v.selected()).toBe("c");
  });

  it("a second tap on the button decides nobody: the next sender's stands there now", () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(5_000);
    const calls = fresh();
    const v = view(model(calls, { waiting: ["a", "b", "c", "d"].map((id) => sender(id)) }), {
      selected: "a",
    });
    const decided = () => calls.decide.map((d) => d.id);
    act(() => {
      v.hook.result.current.decide("receipts", false);
      v.hook.result.current.show(null);
    });
    v.again();
    expect(v.hook.result.current.openId).toBe("b");
    clock.mockReturnValue(5_150);
    act(() => v.hook.result.current.decide("receipts", false));
    v.again();
    expect(decided(), "one press, one sender").toEqual(["a"]);
    expect(v.hook.result.current.openId, "the next sender stays open").toBe("b");
    /* A press of its own decides; a key names its place anew each time and is never held. */
    clock.mockReturnValue(5_400);
    act(() => v.hook.result.current.decide("reads", false));
    v.again();
    expect(decided()).toEqual(["a", "b"]);
    press(v.key("o"));
    v.again();
    expect(decided()).toEqual(["a", "b", "c"]);
    clock.mockRestore();
  });

  it.each<[string, (v: ReturnType<typeof view>) => void, string]>([
    ["opens a sender", (v) => act(() => v.hook.result.current.select("c")), "c"],
    ["opens the one that stands there", (v) => act(() => v.hook.result.current.select("b")), "b"],
    ["walks on", (v) => press(v.key("j")), "c"],
    [
      "walks on and back",
      (v) => {
        press(v.key("j"));
        v.again();
        press(v.key("k"));
      },
      "b",
    ],
    ["opens the card by its key", (v) => press(v.key("s")), "b"],
    ["opens a menu", (v) => act(() => v.hook.result.current.show("place")), "b"],
    ["takes a press back", (v) => press(v.key("z")), "b"],
  ])("a press is taken at once where the person %s after a decision", (_, does, then) => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(5_000);
    const calls = fresh();
    const v = view(model(calls, { waiting: ["a", "b", "c", "d"].map((id) => sender(id)) }), {
      selected: "a",
    });
    act(() => v.hook.result.current.decide("receipts", false));
    v.again();
    does(v);
    v.again();
    act(() => v.hook.result.current.decide("reads", false));
    expect(calls.decide.map((d) => d.id)).toEqual(["a", then]);
    clock.mockRestore();
  });

  it.each<[string, (v: ReturnType<typeof view>) => void]>([
    ["", (v) => press(v.key("o"))],
    [" in the open card", (v) => act(() => v.hook.result.current.decideByKey("ohbox", false))],
  ])("a decision by key%s holds no press: a key is no first tap", (_, decides) => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(5_000);
    const calls = fresh();
    const v = view(model(calls, { waiting: ["a", "b", "c"].map((id) => sender(id)) }), { selected: "a" });
    decides(v);
    v.again();
    act(() => v.hook.result.current.decide("receipts", false));
    expect(calls.decide.map((d) => d.id)).toEqual(["a", "b"]);
    clock.mockRestore();
  });

  it("the second tap on the unsubscribe question's yes decides nobody", () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(5_000);
    const calls = fresh();
    const waiting = ["a", "b"].map((id) => sender(id, { held: [{ id: `${id}-letter` }] as never }));
    const v = view(model(calls, { waiting, unsubClaimOf: (() => "sends") as never }), { selected: "a" });
    act(() => v.hook.result.current.decide("spam", false));
    v.again();
    expect(v.hook.result.current.ask, "asked first").not.toBeNull();
    act(() => v.hook.result.current.answerUnsub(true));
    v.again();
    act(() => v.hook.result.current.decide("receipts", false));
    expect(calls.decide.map((d) => d.id)).toEqual(["a"]);
    clock.mockRestore();
  });

  it("Shift marks read what goes to the Ohbox; the scope chosen is the one sent", () => {
    const calls = fresh();
    const v = view(model(calls, { waiting: [sender("a", { scope: "domain" }), sender("b")] }), {
      selected: "a",
    });
    press(v.key("shift+o"));
    expect(calls.decide).toEqual([{ id: "a", dest: "ohbox", read: true, scope: "domain" }]);
  });

  it("a refused decision (an install that may not decide) leaves the selection where it was", () => {
    const calls = fresh();
    const role = { mode: "blocked", name: null, reason: "no_organizer", oauthOnly: false } as never;
    const v = view(model(calls, { waiting: [sender("a"), sender("b")], role }), { selected: "a" });
    press(v.key("n"));
    expect(calls.decide).toHaveLength(1);
    expect(v.selected()).toBe("a");
  });

  it("a press the model refuses because nothing organizes the mailbox yet stays put and asks nothing", () => {
    const calls = fresh();
    const role = { mode: "organizer", pressRefusal: { kind: "nobody" } } as never;
    const state = model(calls, {
      waiting: [sender("a"), sender("b")],
      role,
      decide: (() => undefined) as never,
      unsubClaimOf: (() => "sends") as never,
    });
    const v = view(state, { selected: "a" });
    press(v.key("o"));
    v.again();
    expect(v.selected()).toBe("a");
    press(v.key("n"));
    expect(v.hook.result.current.ask).toBeNull();
    expect(v.selected()).toBe("a");
  });

  it("a search that leaves only the sender nobody can be asked asks no question, and the press files with an empty grant", () => {
    const calls = fresh();
    /* Two senders at one domain; the field holds only the one whose letters offer no unsubscribe, while the
       claim (read over the whole queue) still says a request would go. */
    const one = sender("one", {
      from: { name: "One", address: "one@shared.example" },
      scope: "domain",
      held: [{ id: "one-letter" }],
    });
    const state = model(calls, {
      waiting: [one],
      unsubClaimOf: (() => "sends") as never,
      bulkUnsubscribeIds: (() => []) as never,
    });
    const v = view(state, { selected: "one" });
    press(v.key("s x"));
    expect(v.hook.result.current.ask, "no question about nobody").toBeNull();
    expect(calls.decide).toEqual([{ id: "one", dest: "spam", read: false, scope: "domain" }]);
    expect(calls.granted, "the decision carries an empty grant, not the whole domain").toEqual([[]]);
  });

  it("a takeover this install asked for goes through and opens the next sender", () => {
    const calls = fresh();
    const role = {
      mode: "blocked",
      name: null,
      reason: "no_organizer",
      oauthOnly: false,
      takeoverAsked: true,
    };
    const v = view(model(calls, { waiting: [sender("a"), sender("b")], role: role as never }), {
      selected: "a",
    });
    press(v.key("o"));
    expect(calls.decide).toEqual([{ id: "a", dest: "ohbox", read: false, scope: "sender" }]);
    expect(v.selected()).toBe("b");
  });

  it("selecting and walking asks the model for nothing", () => {
    const calls = fresh();
    const v = view(model(calls, { waiting: [sender("a"), sender("b")] }), { selected: "a" });
    press(v.key("j"));
    v.again();
    expect(v.selected()).toBe("b");
    act(() => v.hook.result.current.select("a"));
    expect(calls).toEqual(fresh());
  });

  it("Mark all spam asks first: nothing moves before the yes, and the yes moves only the senders it named", () => {
    const calls = fresh();
    const state = model(calls, { waiting: [sender("a"), sender("b")] });
    const v = view(state);
    act(() => v.hook.result.current.askAllSpam());
    const asked = v.hook.result.current.ask;
    expect(asked?.kind === "allSpam" ? asked.senders.map((s) => s.id) : null).toEqual(["a", "b"]);
    expect(calls.allSpam).toEqual([]);
    current = model(calls, { waiting: [sender("a"), sender("b"), sender("late")] });
    v.again();
    act(() => v.hook.result.current.answerAllSpam(true));
    expect(calls.allSpam).toEqual([["a", "b"]]);
    act(() => v.hook.result.current.askAllSpam());
    act(() => v.hook.result.current.answerAllSpam(false));
    expect(calls.allSpam).toHaveLength(1);
  });

  it("ticked senders are asked about every time: a yes to all of them, or to an earlier pick, answers nothing here", () => {
    const calls = fresh();
    const filed: { senders: string[]; dest: string[]; requests: string[]; picked?: boolean }[] = [];
    const state = model(calls, {
      waiting: [sender("a"), sender("b"), sender("c")],
      bulkUnsubscribeIds: (_row, _scope, ids) => [...ids],
      applyAll: (_scopeOf, confirmed, picked) => {
        const entries = [...confirmed!.values()];
        filed.push({
          senders: [...confirmed!.keys()],
          dest: entries.map(({ dest }) => dest),
          requests: entries.flatMap(({ unsubscribeIds }) => unsubscribeIds),
          picked,
        });
      },
    });
    const v = view(state);
    act(() => v.hook.result.current.askAllSpam());
    act(() => v.hook.result.current.answerAllSpam(true));
    expect(calls.allSpam).toHaveLength(1);
    for (const [dest, kind] of [
      ["spam", "pickedSpam"],
      ["spam", "pickedSpam"],
      ["screened", "picked"],
    ] as const) {
      const before = filed.length;
      act(() => v.hook.result.current.decidePicked!(["a", "c"], dest));
      const ask = v.hook.result.current.ask;
      expect(ask?.kind).toBe(kind);
      expect(ask?.kind === kind ? [ask.senders.map(({ id }) => id), ask.unsubscribeCount] : null).toEqual([
        ["a", "c"],
        2,
      ]);
      expect(filed).toHaveLength(before);
      act(() => v.hook.result.current.answerBulk(false));
      expect(filed).toHaveLength(before);
      act(() => v.hook.result.current.decidePicked!(["a", "c"], dest));
      act(() => v.hook.result.current.answerBulk(true));
      expect(filed.slice(before)).toEqual([
        { senders: ["a@a.example", "c@c.example"], dest: [dest, dest], requests: ["a", "c"], picked: true },
      ]);
    }
    act(() => v.hook.result.current.decidePicked!([], "spam"));
    expect(v.hook.result.current.ask).toBeNull();
  });

  it("Escape closes the question first, then what is open beside the sender", () => {
    const calls = fresh();
    const v = view(model(calls, { waiting: [sender("a")] }), { selected: "a" });
    expect(v.key("Escape").disabled).toBe(true);
    act(() => v.hook.result.current.show("card"));
    act(() => v.hook.result.current.askAllSpam());
    press(v.key("Escape"));
    expect(v.hook.result.current.ask).toBeNull();
    expect(v.hook.result.current.shown).toBe("card");
    press(v.key("Escape"));
    expect(v.hook.result.current.shown).toBeNull();
  });

  it("z hands the frame's one undo door the press", () => {
    const v = view(model(fresh(), { waiting: [sender("a")] }));
    press(v.key("z"));
    expect(v.said.undone).toBe(1);
  });

  it("the open sender stays in a filtered list when the filter is not theirs", () => {
    const calls = fresh();
    const rows = [suggesting("a", "reads"), suggesting("b", "spam"), suggesting("c", "reads")];
    const v = view(model(calls, { waiting: rows }), { selected: "a" });
    act(() => v.hook.result.current.filter.choose("reads"));
    v.again();
    expect(v.hook.result.current.rows.map((r) => ("pinned" in r ? r.sender.id : r.id))).toEqual(["a", "c"]);
    expect(v.selected()).toBe("a");
  });
});

describe("the shared providers", () => {
  it("isSharedDomain answers the core's list of shared providers, whatever the case", () => {
    const [anyShared] = [...SHARED_PROVIDER_DOMAINS];
    expect(isSharedDomain(`someone@${anyShared}`)).toBe(true);
    expect(isSharedDomain(`someone@${anyShared!.toUpperCase()}`)).toBe(true);
    expect(isSharedDomain("someone@firma.example")).toBe(false);
  });
});

describe("the model's input", () => {
  it("names every setting: a missing role, mirror or undo window does not compile", () => {
    const noRole = {} as Omit<ScreenerModelInput, "role">;
    const noPresented = {} as Omit<ScreenerModelInput, "presented">;
    const noWindow = {} as Omit<ScreenerModelInput, "releaseWindow">;
    // @ts-expect-error role is required: absent, the hook took any install for the organizer
    const a: ScreenerModelInput = noRole;
    // @ts-expect-error the presented mirror is required: absent, the queue was built from the raw one
    const b: ScreenerModelInput = noPresented;
    // @ts-expect-error the undo window is required: absent, Allow and Not spam offered no Undo
    const c: ScreenerModelInput = noWindow;
    expect([a, b, c]).toHaveLength(3);
  });
});

describe("what the open sender's sentence says", () => {
  it.each([
    "quarantine",
    "per their ohboxBar",
    "Nutze settings.screener",
    "Aus sender_facts",
    "ohmail/Screened",
    "RECENT_CORRECTIONS",
    "per OHBOXBAR",
  ])("keeps internal wording out of both explanations: %s", (rationale) => {
    const ai = { dest: "ohbox" as const, confidence: 0.9, rationale };
    expect(suggestionWords(sender("lumi", { ai }), NO_RUN).reason).toBeNull();
    const coded = suggestionWords(sender("lumi", { ai: { ...ai, reasonCode: "correspondent" } }), NO_RUN);
    expect(coded.why?.key).toBe("aiReasonLine.correspondent");
  });

  it.each([
    "Lumi explains the quarantine rules for pets.",
    "A PayPal receipt for your order.",
    "Your LinkedIn connection writes about a job.",
    "GitHub notifications for your project.",
    "An invoice from billing.example.com.",
    "Das ist eine Rechnung, d.h. ein Beleg.",
    "A newsletter you read in your inbox.",
    "Lumi quotes “projectPlan” from your letter.",
  ])("keeps ordinary wording in both explanations: %s", (rationale) => {
    const ai = { dest: "ohbox" as const, confidence: 0.9, rationale };
    const expected = { key: "aiWhy", values: { why: rationale } };
    expect(suggestionWords(sender("lumi", { ai }), NO_RUN).reason).toEqual(expected);
    const coded = suggestionWords(sender("lumi", { ai: { ...ai, reasonCode: "correspondent" } }), NO_RUN);
    expect(coded.why).toEqual(expected);
  });

  const keys = (s: ScreenerSenderDTO) => suggestionWords(s, NO_RUN).lines.map((l) => l.key);

  it("a real suggestion is the slot's proposal, with how sure it is and its reason", () => {
    const w = suggestionWords(
      sender("lena", { ai: { dest: "ohbox", confidence: 0.92, rationale: "A note" } as never }),
      NO_RUN,
    );
    expect(w.dest).toBe("ohbox");
    expect(w.sure).toBe(0.92);
    expect(w.reason).toEqual({ key: "aiWhy", values: { why: "A note" } });
    expect(w.lines).toEqual([]);
  });

  it("a hold, a run that could not answer and no advice propose nothing, and each says why", () => {
    const hold = sender("h", { ai: { dest: "screener", confidence: 0.9, rationale: "" } as never });
    const cut = sender("c", {
      ai: { dest: "screener", confidence: 0, rationale: "x", noAnswer: "over_quote" } as never,
    });
    for (const s of [hold, cut, sender("n")]) {
      expect(suggestionWords(s, NO_RUN).dest).toBeNull();
      expect(suggestionWords(s, NO_RUN).sure).toBeNull();
    }
    expect(suggestionWords(hold, NO_RUN).badge).toBe("aiHoldChip");
    expect(suggestionWords(cut, NO_RUN).badge).toBe("aiNoAnswerChip");
    expect(cut.ai?.noAnswer).toBe("over_quote");
    expect(suggestionWords(sender("n"), NO_RUN).badge).toBeNull();
    expect(keys(sender("n"))).toEqual([]);
  });

  it("what ohmail measured comes first, before the model's advice", () => {
    const s = sender("x", {
      checked: {
        reason: "impersonation",
        brand: "Bank",
        domainShared: true,
        domain: "mail.example",
        list: true,
      },
      ai: {
        dest: "spam",
        confidence: 0.96,
        rationale: "",
        reasonCode: "impersonation",
        reasonBrand: "Bank",
      } as never,
    });
    const words = suggestionWords(s, NO_RUN);
    expect(words.dest).toBe("spam");
    expect(words.sure).toBe(0.96);
    expect(words.reason).toBeNull();
    expect(words.lines).toEqual([]);
  });
});

it.each(["screened", "spam"] as const)(
  "corrects the middle %s row with the same keys and advances",
  (segment) => {
    const people = ["first", "middle", "last"].map((id) => sender(id));
    const corrections: string[] = [];
    const state = model(fresh(), {
      screenedOut: people,
      spam: people.map((person) => ({ sender: person, pinned: false })),
      allowScreened: (person, dest) => corrections.push(person.id + "/" + dest),
      notSpamToPlace: (row, dest) => corrections.push(row.sender.id + "/" + dest),
    });
    const v = view(state, { segment, selected: "middle" });
    const same = segment === "spam" ? "s x" : "n";
    expect(v.key(same).disabled).toBe(true);
    expect(v.key("shift+o").disabled).toBe(true);
    for (const key of ["o", "s r", "s c", segment === "spam" ? "n" : "s x"]) {
      expect(v.key(key).disabled).toBe(false);
      press(v.key(key));
      expect(v.selected()).toBe("last");
    }
    expect(corrections).toEqual([
      "middle/ohbox",
      "middle/reads",
      "middle/receipts",
      segment === "spam" ? "middle/screened" : "middle/spam",
    ]);
  },
);
