/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  FirstRunAbout,
  FirstRunGround,
  FirstRunRow,
} from "@ohmail/app-logic/mailboxes/first-run/ground";
import { resetDecisionAskedForTests } from "@ohmail/app-logic/mailboxes/first-run/decision-asked";
import mailboxesDe from "../../../messages/mailboxes.de.json" with { type: "json" };
import type { FrameHost } from "../../../src/frame/contract.js";
import { calendar } from "../../../src/calendar/entry.js";
import { mirror, setupPort, WORDS as CALENDAR_WORDS } from "../../calsetup/world.js";
import { Frame } from "../../../src/frame/Frame.js";
import { NONE, type FirstRunWire, type HostCapabilities } from "../../../src/host/index.js";
import { firstRunStage, type FirstRunSlots } from "../../../src/mailboxes/first-run/index.js";
import { WRITE_SLOW_MS, WRITE_TIMEOUT_MS } from "@ohmail/app-logic/mailboxes/first-run/use-writes";
import { TextProvider } from "../../../src/text/index.js";
import frame from "../../../messages/frame.en.json" with { type: "json" };
import screener from "../../../messages/screener.en.json" with { type: "json" };
import { fakeHost, NO_ENGINE } from "../../support/fake-host.js";
import { fakeAddress, movable } from "../../support/fake-window.js";
import { D, J, M, MARKER, MICROSOFT, O, P, WORDS, factorButtons, fakeDoor, id } from "../connect/support.js";

/**
 * THE FIRST RUN AS THE FRAME'S STAGE, over a fake host and a fake ground, driven by role and name. What it asks of the
 * first-run verbs is read off the double; what it says is the catalogue's sentence.
 */
const MESSAGES = { ...WORDS, ...frame, ...screener } as never;
const settle = (): Promise<void> => act(async () => {});
const setup = () => screen.getByRole("button", { name: O.setupMenu });
const press = (name: RegExp): void => {
  const button = screen.queryByRole("button", { name });
  if (button) {
    fireEvent.click(button);
    return;
  }
  fireEvent.click(setup());
  fireEvent.click(screen.getByRole("menuitem", { name }));
};
const aiChoice = (word: string): void => {
  fireEvent.click(screen.getByRole("button", { name: O.aiOff }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: words(word) }));
};
const heading = (): string => screen.getByRole("heading", { level: 1 }).textContent ?? "";
const words = (text: string): RegExp => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);

function enter(): void {
  const active = document.activeElement!;
  const activate = fireEvent.keyDown(active, { key: "Enter" });
  if (activate && active instanceof HTMLButtonElement) fireEvent.click(active);
}

const MAILBOX: FirstRunRow = {
  id: id("mbx-1"),
  address: "me@lichtgrat.example",
  organizerRole: "organizer",
  organizedBy: null,
  organizerChecked: true,
  organizeConsentedAt: null,
  initialImportCompletedAt: null,
  importOver: false,
};
const ABOUT: FirstRunAbout = {
  queuedSenders: 0,
  pull: { screened: 0, history: 0, pulled: 0, whole: false },
  sender: null,
  queueSettling: false,
  rereadQueue: async () => {},
};
const ground = (over: Partial<FirstRunGround> = {}): FirstRunGround => ({
  rows: [MAILBOX],
  account: { onboardingCompletedAt: null },
  accountOrganizer: null,
  about: () => ABOUT,
  refresh: async () => {},
  drawn: () => {},
  ...over,
});

function verbs(over: Partial<FirstRunWire> = {}) {
  return {
    ai: "unset",
    probeMessage: () => null,
    ...over,
    organize: vi.fn<FirstRunWire["organize"]>(over.organize ?? (async () => "stored")),
    complete: vi.fn<FirstRunWire["complete"]>(over.complete ?? (async () => {})),
    setAiEnabled: vi.fn<NonNullable<FirstRunWire["setAiEnabled"]>>(over.setAiEnabled ?? (async () => {})),
  } satisfies FirstRunWire;
}

function stage(o: {
  verbs: FirstRunWire;
  ground: FirstRunGround;
  at?: string;
  door?: "local" | "cloud" | "selfhost";
  factor?: FirstRunSlots["factor"];
  connect?: ReturnType<typeof fakeDoor>["door"];
  calendar?: ReturnType<typeof setupPort>;
  /** The session's account: the host confirms it when it is the scope's. */
  account?: string | null;
}) {
  const facts = movable(o.ground);
  const seen = { asks: [] as Parameters<NonNullable<Exclude<FirstRunSlots["factor"], typeof NONE>>>[0][] };
  /* The ground as a shell's fill reads it: a hook, the facts moved by the case. */
  function useGround(): FirstRunGround {
    return useSyncExternalStore(facts.subscribe, facts.read);
  }
  const slots: FirstRunSlots = {
    factor: o.factor ?? factorButtons(seen),
    pair: NONE,
    aiProvider: NONE,
    calendar: NONE,
    ground: useGround,
  };
  const calendarWorld = o.calendar && mirror();
  const made = fakeHost({
    engine: calendarWorld?.engine ?? NO_ENGINE,
    ...(calendarWorld
      ? {
          calendar,
          products: "both",
          wires: { calendar: { ...calendarWorld.port, setup: o.calendar } },
        }
      : {}),
    service: "self",
    scope: "acct-1",
    ...(o.account === undefined ? {} : { account: o.account }),
    stages: { firstRun: firstRunStage(slots) },
    address: fakeAddress(o.at ?? "#/first-run"),
  });
  const capabilities: HostCapabilities = { ...made.host.capabilities, firstRunDoor: o.door ?? "cloud" };
  const host: FrameHost = {
    ...made.host,
    capabilities,
    wires: { ...made.host.wires, firstRun: o.verbs, connect: o.connect ?? NONE },
  };
  render(
    <TextProvider
      locale="en"
      messages={o.calendar ? { ...CALENDAR_WORDS.en, ...MESSAGES } : MESSAGES}
      timeZone="UTC"
    >
      <Frame host={host} />
    </TextProvider>,
  );
  return { facts, seen, address: made.address };
}

beforeEach(() => {
  sessionStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

describe("calendar at the end of the first run", () => {
  const ready = ground({
    rows: [{ ...MAILBOX, organizeConsentedAt: "2026-11-01T00:00:00Z", importOver: true }],
  });

  it("opens ohmail in one press and completes mail setup without enabling Calendar", async () => {
    const v = verbs({ ai: "off" });
    const calendar = setupPort(async () => ["icloud"]);
    const { address, facts } = stage({ verbs: v, ground: ready, calendar });
    await settle();
    press(words(O.doneOpen));
    await settle();
    expect(v.complete).toHaveBeenCalledOnce();
    expect(calendar.saveSettings).not.toHaveBeenCalled();
    expect(address.read()).toBe("#/ohbox");
    act(() => {
      facts.set({ ...ready, account: { onboardingCompletedAt: "2026-11-02T00:00:00Z" } });
      address.write("#/first-run", "push");
    });
    await settle();
    expect(screen.queryByRole("button", { name: /^Set up calendar/ })).toBeNull();
  });

  it("leads to the Screener while senders wait there, with the Ohbox beside it and the calendar as an offer", async () => {
    const v = verbs({ ai: "off" });
    const letter = { subject: "Your order", begins: "Thank you for ordering" };
    const who = { name: "Clara Fontaine", address: "clara@fresh.example", since: "" };
    const sender = { ...who, held: 1, waiting: 26, letter, decide: vi.fn() };
    const waits = ground({ rows: ready.rows, about: () => ({ ...ABOUT, queuedSenders: 26, sender }) });
    const { address } = stage({ verbs: v, ground: waits, calendar: setupPort(async () => ["icloud"]) });
    await settle();
    /* The letter the question is about. */
    expect(screen.getByText(letter.subject)).toBeTruthy();
    expect(screen.getByText(letter.begins)).toBeTruthy();
    expect(screen.getByText("26 left")).toBeTruthy();
    press(/^Screen out/);
    await settle();
    expect(sender.decide).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: words(O.openOhbox) })).toBeTruthy();
    expect(screen.getByRole("button", { name: words(O.calendarSetUp) })).toBeTruthy();
    press(words(O.openScreener));
    await settle();
    expect(v.complete).toHaveBeenCalledOnce();
    expect(address.read()).toBe("#/screener");
  });

  /* The completion stamp is not stored: the press still leaves the setup, and the next start asks the
     completion again, because the stamp is what row 1 reads. */
  it("the completion request fails: both presses leave the setup", async () => {
    const waits = ground({
      rows: ready.rows,
      about: () => ({
        ...ABOUT,
        queuedSenders: 26,
        sender: {
          name: "Clara Fontaine",
          address: "clara@fresh.example",
          since: "",
          held: 1,
          waiting: 26,
          letter: { subject: "Your order", begins: "Thank you for ordering" },
          decide: vi.fn(),
        },
      }),
    });
    const refuse = vi.fn(async () => {
      throw new Error("the completion is not stored");
    });
    const leaving = async (name: RegExp): Promise<string> => {
      const v = verbs({ ai: "off", complete: refuse });
      const { address } = stage({ verbs: v, ground: waits });
      await settle();
      press(/^Screen out/);
      await settle();
      press(name);
      await settle();
      return address.read();
    };
    expect(await leaving(words(O.openScreener)), "Open the Screener").toBe("#/screener");
    cleanup();
    expect(await leaving(words(O.openOhbox)), "Ohbox").toBe("#/ohbox");
    expect(refuse).toHaveBeenCalledTimes(2);
  });

  it("enables Calendar and finishes mail setup before opening calendar setup", async () => {
    const v = verbs({ ai: "off" });
    const calendar = setupPort(async () => ["icloud"]);
    const { address } = stage({ verbs: v, ground: ready, calendar });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /^Set up calendar/ }));
    await settle();
    expect(calendar.saveSettings).toHaveBeenCalledWith({ enabled: true });
    expect(v.complete).toHaveBeenCalledOnce();
    expect(address.read()).toMatch(/^#\/cal\/cal-setup/);
    expect(await screen.findByRole("button", { name: "iCloud" })).toBeTruthy();
  });
});

it("starts with provider tiles and asks for the address after a provider is chosen", async () => {
  stage({ verbs: verbs(), ground: ground({ rows: [] }), door: "selfhost", connect: fakeDoor().door });
  press(words(O.welcomeStart));
  await settle();
  expect(heading()).toContain("My mail is with");
  expect(screen.queryByLabelText(O.password)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Gmail" }));
  expect(screen.getByRole("textbox", { name: O.address })).toBeTruthy();
  expect(screen.getByLabelText(O.password)).toBeTruthy();
});

it("shows the folder map and the import choice before the same Agree press", async () => {
  const v = verbs({
    countDecision: async () => ({ letters: 3, senders: 2, total: 3, complete: true, mirrored: true }),
  });
  stage({
    verbs: v,
    ground: ground({
      about: () => ({ ...ABOUT, historyCount: async (window) => (window === "365" ? 12 : 27) }),
    }),
  });
  await settle();
  const history = () => screen.getByText("in History").parentElement;
  expect(history()?.textContent).toBe("12in History");
  expect(screen.getByText(O.countMessages).querySelector(".oh-dot")).toBeNull();
  expect(screen.getByText(O.mapNewFolders).querySelector(".oh-dot")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: O.windowYear }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: words(O.win90) }));
  await settle();
  expect(history()?.textContent).toBe("27in History");
  expect(screen.getByText(O.mapOhbox)).toBeTruthy();
  expect(screen.getByRole("button", { name: O.win90 })).toBeTruthy();
  expect(v.organize).not.toHaveBeenCalled();
  press(words(O.agree));
  await settle();
  expect(v.organize).toHaveBeenCalledOnce();
});

it("holds focus on the step while organizer checking blocks Continue, then offers Continue", async () => {
  const awaiting = { ...MAILBOX, organizerRole: "reader" as const, organizerChecked: false };
  const v = verbs();
  const s = stage({ verbs: v, ground: ground({ rows: [awaiting] }), door: "selfhost" });
  await settle();
  expect(heading()).toBe(O.resumeCheckingTitle);
  const waiting = screen.getByRole<HTMLButtonElement>("button", { name: words(O.continue) });
  expect(waiting.disabled).toBe(true);
  expect(document.activeElement).toBe(waiting.form);
  enter();
  await settle();
  expect(heading()).toBe(O.resumeCheckingTitle);
  expect(screen.queryByRole("button", { name: words(O.cancelConfirm) })).toBeNull();

  act(() => s.facts.set(ground({ rows: [{ ...awaiting, organizerChecked: true }] })));
  await settle();
  expect(heading()).toContain(O.organizeLast.split("<window>")[0]!.trim());
  expect(document.activeElement).toBe(screen.getByRole("button", { name: words(O.agree) }));
});

describe("the AI question stops the run and asks; nothing is spent before the press", () => {
  const consented = { ...MAILBOX, organizeConsentedAt: "2026-11-01T00:00:00Z" };

  it("asks with AI unset, and the answer is one write, after the press", async () => {
    const v = verbs();
    stage({ verbs: v, ground: ground({ rows: [consented] }) });
    await settle();
    expect(heading()).toContain(O.aiSay.split("<on>")[0]!.trim());
    expect(v.setAiEnabled).not.toHaveBeenCalled();
    aiChoice(O.aiOn);
    press(words(O.continue));
    await settle();
    expect(v.setAiEnabled.mock.calls).toEqual([[true]]);
  });

  it.each(["cloud", "local", "selfhost"] as const)(
    "says what enabling AI sends at the %s door",
    async (door) => {
      const v = verbs({ selfhostAi: true });
      stage({ verbs: v, ground: ground({ rows: [consented] }), door });
      await settle();
      const draft = () => screen.queryByText(/^A draft sends/);
      expect(draft()).toBeNull();

      aiChoice(O.aiOn);
      expect(screen.getByText(door === "local" ? O.aiSendsOwn : O.aiSends)).toBeTruthy();
      if (door === "cloud") {
        expect(screen.getByText(/^A draft sends/).textContent).toBe(O.aiDraftSends);
      } else {
        expect(draft()).toBeNull();
      }
      expect(v.setAiEnabled).not.toHaveBeenCalled();
    },
  );

  it("a second ↵ while the answer is on its way writes nothing more: the step's form waits for its write", async () => {
    let answer: () => void = () => {};
    const setAiEnabled = vi.fn(() => new Promise<void>((resolve) => (answer = resolve)));
    stage({ verbs: verbs({ setAiEnabled }), ground: ground({ rows: [consented] }) });
    await settle();
    expect(heading()).toContain(O.aiSay.split("<on>")[0]!.trim());
    aiChoice(O.aiOn);
    press(words(O.continue));
    await settle();
    expect(setAiEnabled).toHaveBeenCalledTimes(1);
    /* The answer is no press of the gate's one slot: the form's own wait alone holds a second one. */
    fireEvent.submit(screen.getByRole("heading", { level: 1 }).closest("form")!);
    await settle();
    expect(setAiEnabled).toHaveBeenCalledTimes(1);
    await act(async () => answer());
    await settle();
  });

  it("offers no yes where a self-hosted server has no model: no is the only answer", async () => {
    const v = verbs();
    stage({ verbs: v, ground: ground({ rows: [consented] }), door: "selfhost" });
    await settle();
    expect(screen.queryByRole("button", { name: O.aiOff })).toBeNull();
    expect(screen.getByText(O.aiRulesOnly)).toBeTruthy();
    press(words(O.continue));
    await settle();
    expect(v.setAiEnabled.mock.calls).toEqual([[false]]);
  });

  /* The account's switch rests on and nobody answered: the posture is "unset", and the flow asks — a
     self-hosted server with no model included, where the question is the rules-only page. */
  it("a resume of a self-hosted run with no model, the switch on and unanswered, shows the AI step, and setup does not end without its press", async () => {
    const v = verbs({ selfhostAi: false });
    stage({
      verbs: v,
      ground: ground({
        rows: [consented],
        account: { onboardingCompletedAt: "2026-11-02T00:00:00Z" },
      }),
      at: "#/first-run/again?mailbox=mbx-1",
      door: "selfhost",
    });
    await settle();
    press(words(O.agree));
    await settle();
    expect(heading()).toContain(O.aiSay.split("<on>")[0]!.trim());
    expect(screen.getByText(O.aiRulesOnly)).toBeTruthy();
    expect(screen.queryByRole("button", { name: O.aiOff })).toBeNull();
    expect(v.setAiEnabled).not.toHaveBeenCalled();
    press(words(O.continue));
    await settle();
    expect(v.setAiEnabled.mock.calls).toEqual([[false]]);
    expect(heading()).not.toContain(O.aiSay.split("<on>")[0]!.trim());
  });

  /* The add asks its own Agree for the consent; the install's AI answer is not the add's to write. */
  it("adding a second mailbox writes no AI setting", async () => {
    const v = verbs({ selfhostAi: false });
    stage({
      verbs: v,
      ground: ground({
        rows: [MAILBOX, { ...MAILBOX, id: id("mbx-2") }],
        account: { onboardingCompletedAt: "2026-11-02T00:00:00Z" },
      }),
      at: "#/first-run/add?mailbox=mbx-2&list=1",
      door: "selfhost",
    });
    await settle();
    press(words(O.continue));
    await settle();
    expect(heading()).toContain(O.organizeLast.split("<window>")[0]!.trim());
    press(words(O.agree));
    await settle();
    expect(v.organize).toHaveBeenCalledOnce();
    expect(v.setAiEnabled).not.toHaveBeenCalled();
  });
});

describe("Agree is one call, carrying the consent, the window and the scope", () => {
  const BODY = { screening: { dormancyDays: 365, scope: "window" }, intent: "join" };
  const toWindow = async (): Promise<void> => {
    await settle();
    expect(heading()).toContain(O.organizeLast.split("<window>")[0]!.trim());
    await settle();
    expect(heading()).toContain(O.organizeLast.split("<window>")[0]!.trim());
  };

  it("sends one organize for the mailbox the run is about, the year's window as offered", async () => {
    const v = verbs();
    stage({ verbs: v, ground: ground() });
    await toWindow();
    press(words(O.agree));
    await settle();
    expect(v.organize.mock.calls).toEqual([[MAILBOX.id, BODY, expect.any(AbortSignal)]]);
  });

  it("opens the window on its chosen radio, moves with Arrow Up, and agrees from the new choice with Enter", async () => {
    const v = verbs();
    stage({ verbs: v, ground: ground() });
    await toWindow();
    const slot = screen.getByRole("button", { name: O.windowYear });
    slot.focus();
    fireEvent.click(slot);
    const chosen = screen.getByRole("menuitemradio", { name: words(O.win365), checked: true });
    expect(chosen.getAttribute("aria-checked")).toBe("true");
    chosen.focus();
    fireEvent.keyDown(chosen, { key: "ArrowUp" });
    const earlier = screen.getByRole("menuitemradio", { name: words(O.win180) });
    expect(document.activeElement).toBe(earlier);
    fireEvent.click(earlier);
    expect(slot.textContent).toBe(O.win180);
    expect(v.organize).not.toHaveBeenCalled();
    const agree = screen.getByRole("button", { name: words(O.agree) });
    agree.focus();
    enter();
    await settle();
    expect(v.organize.mock.calls).toEqual([
      [MAILBOX.id, { ...BODY, screening: { ...BODY.screening, dormancyDays: 180 } }, expect.any(AbortSignal)],
    ]);
  });

  it("a press that stored nothing says so and stays", async () => {
    const v = verbs({ organize: vi.fn(async () => "gone") });
    stage({ verbs: v, ground: ground() });
    await toWindow();
    press(words(O.agree));
    await settle();
    expect(screen.getByText(O.windowGone)).toBeTruthy();
    expect(heading()).toContain(O.organizeLast.split("<window>")[0]!.trim());
  });

  it("does not leave Agree at Starting forever when the organizer request never answers", async () => {
    vi.useFakeTimers();
    try {
      const organize = vi.fn(() => new Promise<string>(() => {}));
      const v = verbs({ organize: organize as never });
      stage({ verbs: v, ground: ground() });
      await toWindow();
      press(words(O.agree));
      expect(organize).toHaveBeenCalledOnce();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(WRITE_SLOW_MS);
      });
      expect(screen.getByText(O.writeStillRunning)).toBeTruthy();
      expect(screen.getByRole("button", { name: words(O.pullLeave) })).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS - WRITE_SLOW_MS);
      });
      expect(screen.getByText(O.writeTimedOut)).toBeTruthy();
      expect(screen.getByRole("button", { name: words(O.agree) })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("the second factor is asked only on the server's refusal, the same press is sent once more, and never twice", async () => {
    const windowClosed = {
      status: 403,
      code: "step_up_required",
      message: "Confirm it is you.",
      details: {},
    };
    const organize = vi.fn(async () => {
      throw windowClosed;
    });
    const v = verbs({ organize });
    const s = stage({ verbs: v, ground: ground() });
    await toWindow();
    press(words(O.agree));
    await settle();
    expect(organize).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog", { name: "the second factor" })).toBeTruthy();
    expect(s.seen.asks.length).toBeGreaterThan(0);
    expect(screen.getByText(O.windowStepUp)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "verify" }));
    await settle();
    expect(organize).toHaveBeenCalledTimes(2);
    expect(organize.mock.calls[1]).toEqual(organize.mock.calls[0]);
    expect((organize.mock.calls[1] as unknown[])[1]).toBe((organize.mock.calls[0] as unknown[])[1]);
    expect(screen.queryByRole("dialog", { name: "the second factor" })).toBeNull();
    expect(screen.getByText(D.stepUpExpired)).toBeTruthy();
  });

  it("Cancel sends nothing; with no dialog to ask, nothing is parked and it says to sign in again", async () => {
    const windowClosed = {
      status: 403,
      code: "step_up_required",
      message: "Confirm it is you.",
      details: {},
    };
    const organize = vi.fn(async () => {
      throw windowClosed;
    });
    stage({ verbs: verbs({ organize }), ground: ground() });
    await toWindow();
    press(words(O.agree));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "cancel" }));
    await settle();
    expect(organize).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: "the second factor" })).toBeNull();
    cleanup();
    const bare = vi.fn(async () => {
      throw windowClosed;
    });
    stage({ verbs: verbs({ organize: bare }), ground: ground(), factor: NONE });
    await toWindow();
    press(words(O.agree));
    await settle();
    expect(bare).toHaveBeenCalledTimes(1);
    expect(screen.getByText(D.stepUpExpired)).toBeTruthy();
  });

  it("the run moved to another mailbox while Agree is on its way: no factor is asked for the press it was moved under, nothing ran, and the other mailbox's run starts new", async () => {
    const windowClosed = {
      status: 403,
      code: "step_up_required",
      message: "Confirm it is you.",
      details: {},
    };
    const refuse: ((thrown: unknown) => void)[] = [];
    const organize = vi.fn(() => new Promise<string>((_taken, refused) => void refuse.push(refused)));
    const other = { ...MAILBOX, id: id("mbx-2"), address: "post@berghof.example" };
    const s = stage({
      verbs: verbs({ organize }),
      ground: ground({ rows: [MAILBOX, other] }),
      at: "#/first-run/again?mailbox=mbx-1",
    });
    await toWindow();
    press(words(O.agree));
    await settle();
    expect(organize).toHaveBeenCalledTimes(1);
    // The route names the other mailbox while the press is still on its way.
    act(() => s.address.visit("#/first-run/again?mailbox=mbx-2"));
    await settle();
    await act(async () => refuse[0]!(windowClosed));
    await settle();
    const asked = screen.queryByRole("dialog", { name: "the second factor" }) !== null;
    if (asked) {
      fireEvent.click(screen.getByRole("button", { name: "verify" }));
      await settle();
    }
    expect({ asked, organizes: organize.mock.calls.length }).toEqual({ asked: false, organizes: 1 });
    /* A run about another mailbox is a new run: it opens on its own statement, and no word of the press it was moved
       under stands on it. */
    expect(heading()).toContain(O.organizeLast.split("<window>")[0]!.trim());
    expect(screen.queryByText(M.cancelledNothingChanged)).toBeNull();
  });
});

describe("the mailbox step is the one connect form, and the mode is the route's, never a default", () => {
  const typed = (mode: "seed" | "add" = "add"): void => {
    fireEvent.change(screen.getByLabelText(O.address), { target: { value: "me@lichtgrat.example" } });
    fireEvent.click(screen.getByRole("button", { name: words(P.otherShort) }));
    if (mode === "seed") fireEvent.click(screen.getByText(J.manualPorts));
    fireEvent.change(screen.getByLabelText(O.imapHost), { target: { value: "mail-a.home.arpa" } });
    fireEvent.change(screen.getByLabelText(O.smtpHost), { target: { value: "mail-b.home.arpa" } });
    fireEvent.change(screen.getByLabelText(O.password), { target: { value: MARKER } });
    press(words(mode === "seed" ? J.manualConnect : O.connect));
  };

  for (const [at, mode] of [
    ["#/first-run", "seed"],
    ["#/first-run/add", "add"],
  ] as const) {
    it(`${at} connects as ${mode}`, async () => {
      const wire = fakeDoor({ connect: [{ ok: true, value: { mailboxId: id("mbx-2"), address: null } }] });
      stage({ verbs: verbs(), ground: ground({ rows: [] }), at, connect: wire.door });
      await settle();
      if (at === "#/first-run") press(words(O.welcomeStart));
      await settle();
      typed(mode);
      await settle();
      expect(wire.of("connect").map((c) => (c.sent as { mode: string }).mode)).toEqual([mode]);
    });
  }

  it("an add returns to the mailbox list, where another can be added before Continue", async () => {
    const wire = fakeDoor({ connect: [{ ok: true, value: { mailboxId: id("mbx-2"), address: null } }] });
    const s = stage({
      verbs: verbs(),
      ground: ground({ rows: [] }),
      at: "#/first-run/add",
      connect: wire.door,
    });
    await settle();
    typed();
    await settle();
    expect(s.address.writes).toEqual([{ next: "#/first-run/add?mailbox=mbx-2&list=1", how: "replace" }]);
    act(() => s.address.visit("#/first-run/add?mailbox=mbx-2&list=1"));
    act(() => s.facts.set(ground({ rows: [{ ...MAILBOX, id: id("mbx-2") }] })));
    await settle();
    expect(heading()).toContain(O.myMailboxes.replace(/\.$/, ""));
    expect(screen.getByRole("button", { name: O.addMailbox })).toBeTruthy();
    expect(document.body.innerHTML).not.toContain(MARKER);
    expect([...document.querySelectorAll("input")].some((i) => i.value.includes(MARKER))).toBe(false);
  });

  it("Continue on the list goes on with setup: the first run while it is open, the add once setup was left", async () => {
    const second = { ...MAILBOX, id: id("mbx-2") };
    const open = stage({
      verbs: verbs(),
      ground: ground({ rows: [MAILBOX, second] }),
      at: "#/first-run/add?mailbox=mbx-2&list=1",
    });
    await settle();
    press(words(O.continue));
    await settle();
    expect(open.address.read()).toBe("#/first-run?mailbox=mbx-2");
    expect(heading()).toContain(O.organizeLast.split("<window>")[0]!.trim());
    cleanup();
    /* Setup was left before this mailbox was added: a first run stays closed, so the add asks for its own Agree. */
    const left = stage({
      verbs: verbs(),
      ground: ground({ rows: [MAILBOX, second], account: { onboardingCompletedAt: "2026-11-02T00:00:00Z" } }),
      at: "#/first-run/add?mailbox=mbx-2&list=1",
    });
    await settle();
    press(words(O.continue));
    await settle();
    expect(left.address.read()).toBe("#/first-run/add?mailbox=mbx-2");
    expect(heading(), "the mailbox added after setup was never asked about").toContain(
      O.organizeLast.split("<window>")[0]!.trim(),
    );
  });

  it("with no connect wire the step draws no form", async () => {
    stage({ verbs: verbs(), ground: ground({ rows: [] }), at: "#/first-run/add" });
    await settle();
    expect(heading()).toContain(O.mailboxTitle);
    expect(screen.queryByLabelText(O.password)).toBeNull();
  });
});

/**
 * THE MICROSOFT SIGN-IN BY CODE STAYS IN SETUP. First setup, Run setup again and Add a mailbox are one way through:
 * a code kept across a reload is offered again before the provider choice, and stays watched (the shell polls while
 * somebody listens), on every one of the three routes, and only for the account the host has confirmed.
 */
describe("a sign-in by code stays on the setup stage", () => {
  const DEVICE = { microsoft: { redirect: false, device: true } } as const;
  const KEPT = {
    kind: "shown",
    code: "Mango",
    openAt: "https://microsoft.com/devicelogin",
    until: Date.now() + 600_000,
  } as const;

  for (const [at, rows, stays] of [
    ["#/first-run", [], "#/first-run"],
    ["#/first-run/again", [MAILBOX], "#/first-run/add"],
    ["#/first-run/add", [MAILBOX], "#/first-run/add"],
  ] as const) {
    it(`${at}: the kept code is offered before the provider choice and stays watched`, async () => {
      const device = fakeDoor({ ways: DEVICE, code: true, kept: KEPT });
      const s = stage({
        verbs: verbs(),
        ground: ground({ rows: [...rows] }),
        at,
        connect: device.door,
        account: "acct-1",
      });
      await settle();
      if (screen.queryByRole("button", { name: words(O.welcomeStart) })) press(words(O.welcomeStart));
      await settle();
      /* Run setup again reaches the mailbox step through its list: Start over, keep the mailbox, add one (the run's
         own add, still on the stage). */
      if (at === "#/first-run/again") {
        press(words(O.restart));
        await settle();
        fireEvent.click(screen.getByRole("button", { name: words(O.restartKeep) }));
        await settle();
        fireEvent.click(screen.getByRole("button", { name: O.addMailbox }));
        await settle();
      }
      expect(device.of("resume").length).toBeGreaterThan(0);
      expect(screen.getByText("Mango")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: MICROSOFT }),
        "the provider choice stood over the code",
      ).toBeNull();
      expect(device.live.listeners(), "nobody listens, so the shell stops polling").toBeGreaterThan(0);
      expect(s.address.read(), "the code sent the person away from setup").toBe(stays);
      act(() => device.live.set({ ...KEPT, until: KEPT.until - 5_000 }));
      expect(screen.getByText("Mango")).toBeTruthy();
      expect(device.of("stop")).toEqual([]);
    });
  }

  it("an account the host has not confirmed is offered no kept code, and nothing watches it", async () => {
    const device = fakeDoor({ ways: DEVICE, code: true, kept: KEPT });
    stage({
      verbs: verbs(),
      ground: ground({ rows: [MAILBOX] }),
      at: "#/first-run/add",
      connect: device.door,
      account: null,
    });
    await settle();
    expect(device.of("resume")).toEqual([]);
    expect(screen.queryByText("Mango")).toBeNull();
    expect(device.live.listeners()).toBe(0);
  });
});

describe("a step says its lead: the sentence that explains it is on screen with its title", () => {
  const consented = { ...MAILBOX, organizeConsentedAt: "2026-11-01T00:00:00Z" };
  const cases: readonly (readonly [string, string, FirstRunGround, string])[] = [
    ["the welcome", "#/first-run", ground({ rows: [] }), O.welcomeTitle.replace(/\.$/, "")],
    ["the connect step of an add", "#/first-run/add", ground({ rows: [] }), O.mailboxTitle],
    ["the AI question", "#/first-run", ground({ rows: [consented] }), O.aiRulesOnly],
    ["a run whose mailbox is gone", "#/first-run/again?mailbox=mbx-gone", ground(), O.vanishedLead],
  ];
  for (const [name, at, facts, lead] of cases) {
    it(`${name} says its lead`, async () => {
      stage({ verbs: verbs(), ground: facts, at });
      await settle();
      if (name === "the welcome" || name === "the connect step of an add") {
        expect(heading()).toContain(lead.replace(/\.$/, ""));
      } else {
        expect(screen.getByText(lead)).toBeTruthy();
      }
    });
  }

  it("the window says its lead beside the choice", async () => {
    stage({ verbs: verbs(), ground: ground() });
    await settle();
    await settle();
    expect(heading()).toContain(O.organizeLast.split("<window>")[0]!.trim());
    expect(screen.getByText(O.nothingMoves)).toBeTruthy();
    expect(screen.queryByText(/Senders with mail inside the window/)).toBeNull();
  });
});

describe("the route's word is a claim, answered by the account's own rows", () => {
  for (const word of ["mbx-gone", "..%2F..%2Fsessions", "mbx-1%2F..%2F"]) {
    it(`a run naming ${word} is refused by name and sends nothing`, async () => {
      const v = verbs();
      stage({ verbs: v, ground: ground(), at: `#/first-run/again?mailbox=${word}` });
      await settle();
      expect(heading()).toContain(O.vanishedTitle);
      expect(v.organize).not.toHaveBeenCalled();
      expect(screen.queryByLabelText(O.password)).toBeNull();
    });
  }

  it("an add naming a mailbox the rows do not hold yet waits in words: no form, and nothing is asked of a wire", async () => {
    const wire = fakeDoor();
    const v = verbs();
    const s = stage({
      verbs: v,
      ground: ground({ rows: [MAILBOX] }),
      at: "#/first-run/add?mailbox=mbx-2",
      connect: wire.door,
    });
    await settle();
    expect(heading()).toContain(O.resumeCheckingTitle);
    expect(screen.getByText(O.resumeChecking)).toBeTruthy();
    expect(screen.queryByLabelText(O.password)).toBeNull();
    expect(screen.queryByLabelText(O.address)).toBeNull();
    expect(wire.of("probe")).toEqual([]);
    expect(wire.of("connect")).toEqual([]);
    expect(v.organize).not.toHaveBeenCalled();
    /* The row arrives: the run goes on with the mailbox the account's own list holds. */
    act(() => s.facts.set(ground({ rows: [MAILBOX, { ...MAILBOX, id: id("mbx-2") }] })));
    await settle();
    expect(heading()).toContain(O.organizeLast.split("<window>")[0]!.trim());
  });
});

/**
 * ↵ belongs to one thing at a time, and the keys stand in it. The two questions (Close setup, Start over) are the
 * kit's dialog: asked, it takes the keys on its first answer, so ↵ answers the question and never runs the step's verb
 * behind it; Escape and Back take it back, and the keys are where the person was. Whatever was asked last has them: a
 * question asked over an open second-factor prompt, and a prompt asked from within a question.
 */
describe("the keys stand in what was asked last", () => {
  const WINDOW_CLOSED = { status: 403, code: "step_up_required", message: "Confirm it is you.", details: {} };
  const focused = (): Element | null => document.activeElement;
  const escape = (): void => void fireEvent.keyDown(focused() ?? document.body, { key: "Escape" });
  const question = (name: string): HTMLElement => screen.getByRole("dialog", { name });
  const stepForm = (): HTMLFormElement => screen.getByRole("heading", { level: 1 }).closest("form")!;

  it("Escape asks to close with the keys on its first verb, ↵'s own press there closes setup once, and taken back they are where the person was", async () => {
    const v = verbs();
    stage({ verbs: v, ground: ground() });
    await settle();
    const forward = screen.getByRole("button", { name: words(O.agree) });
    expect(focused()).toBe(forward);
    /* The person is on the foot's Cancel setup, not where the step opened. */
    const footCancel = setup();
    footCancel.focus();

    escape();
    await settle();
    expect(focused()).toBe(within(question(O.cancel)).getByRole("button", { name: words(O.cancelConfirm) }));
    expect(stepForm().contains(focused())).toBe(false);

    escape();
    await settle();
    expect(screen.queryByRole("dialog", { name: O.cancel })).toBeNull();
    expect(focused()).toBe(footCancel);

    escape();
    await settle();
    fireEvent.click(focused()!);
    await settle();
    expect(v.complete).toHaveBeenCalledTimes(1);
    expect(v.organize).not.toHaveBeenCalled();
  });

  it("after Start over, Escape takes the question back with the keys where the person was, and two ↵ where the keys stand never organize the mailbox", async () => {
    const v = verbs();
    stage({ verbs: v, ground: ground() });
    await settle();
    /* Start over, pressed by the keys. */
    const over = setup();
    over.focus();
    press(words(O.restart));
    await settle();
    expect(focused()).toBe(within(question(O.restart)).getByRole("button", { name: words(O.restartKeep) }));

    escape();
    await settle();
    const after = {
      asked: [O.cancel, O.restart].filter((name) => screen.queryByRole("dialog", { name }) !== null).length,
      keysOnStartOver: focused() === over,
    };
    /* Two ↵ where the keys stand. */
    for (let press = 0; press < 2; press += 1) {
      fireEvent.click(focused()!);
      await settle();
    }
    expect({
      ...after,
      organize: v.organize.mock.calls.length,
      complete: vi.mocked(v.complete).mock.calls.length,
    }).toEqual({
      asked: 0,
      keysOnStartOver: true,
      organize: 0,
      complete: 0,
    });
  });

  it("while a question stands the step behind it runs nothing: its form's submit sends nothing, and ↵ on the question's first answer closes setup once", async () => {
    const v = verbs();
    stage({ verbs: v, ground: ground() });
    await settle();
    await settle();
    expect(heading()).toContain(O.organizeLast.split("<window>")[0]!.trim());

    escape();
    await settle();
    expect(focused()).toBe(within(question(O.cancel)).getByRole("button", { name: words(O.cancelConfirm) }));
    /* The step's own ↵, behind the question: Agree's form. */
    fireEvent.submit(stepForm());
    await settle();
    expect(v.organize).not.toHaveBeenCalled();
    expect(heading()).toContain(O.organizeLast.split("<window>")[0]!.trim());

    fireEvent.click(focused()!);
    await settle();
    expect(v.complete).toHaveBeenCalledTimes(1);
    expect(v.organize).not.toHaveBeenCalled();
  });

  it("a question asked while the other stands is asked anew: the foot's Start over, pressed while Close setup's question stands, puts the keys on Keep the mailbox", async () => {
    stage({ verbs: verbs(), ground: ground() });
    await settle();
    escape();
    await settle();
    expect(focused()).toBe(within(question(O.cancel)).getByRole("button", { name: words(O.cancelConfirm) }));

    const over = setup();
    over.focus();
    fireEvent.click(over);
    fireEvent.click(screen.getByRole("menuitem", { name: words(O.restart) }));
    await settle();
    expect(screen.queryByRole("dialog", { name: O.cancel })).toBeNull();
    expect(focused()).toBe(within(question(O.restart)).getByRole("button", { name: words(O.restartKeep) }));
  });

  it("a question asked while a write is on its way: its first verb cannot be pressed yet, so the keys stand on its way out, in the question and never in the step's form, and stay in it once the verb can be pressed", async () => {
    let answer: (value: string) => void = () => {};
    const organize = vi.fn(() => new Promise<string>((resolve) => (answer = resolve)));
    const v = verbs({ organize: organize as never });
    stage({ verbs: v, ground: ground() });
    await settle();
    await settle();
    press(words(O.agree));
    await settle();
    expect(organize).toHaveBeenCalledTimes(1);

    escape();
    await settle();
    const asked = question(O.cancel);
    const close = within(asked).getByRole("button", { name: words(O.cancelConfirm) }) as HTMLButtonElement;
    const out = within(asked).getByRole("button", { name: words(O.back) });
    expect(close.disabled).toBe(true);
    expect(focused()).toBe(out);
    expect(stepForm().contains(focused())).toBe(false);
    /* ↵ in the question runs nothing of the step: the press on its way stays the only one. */
    fireEvent.keyDown(focused()!, { key: "Enter" });
    await settle();
    expect(organize).toHaveBeenCalledTimes(1);

    /* The write ends with nothing stored: the step stays, the question stands, and the keys are still in it. */
    await act(async () => answer("gone"));
    await settle();
    expect(close.disabled).toBe(false);
    expect(asked.contains(focused())).toBe(true);
    expect(stepForm().contains(focused())).toBe(false);
  });

  it("a question asked over an open second-factor prompt has the keys: the prompt does not keep them ahead of it", async () => {
    const organize = vi.fn(async () => {
      throw WINDOW_CLOSED;
    });
    stage({ verbs: verbs({ organize }), ground: ground() });
    await settle();
    await settle();
    press(words(O.agree));
    await settle();
    const prompt = screen.getByRole("dialog", { name: "the second factor" });
    /* The person is in the prompt. */
    within(prompt).getByRole("button", { name: "verify" }).focus();
    expect(prompt.contains(focused())).toBe(true);

    escape();
    await settle();
    expect(focused()).toBe(within(question(O.cancel)).getByRole("button", { name: words(O.cancelConfirm) }));
  });

  it("a prompt asked from within a question keeps the keys while it stands; when it leaves, the question has them again, never the step's form", async () => {
    const forgetMailbox = vi.fn(async () => {
      throw WINDOW_CLOSED;
    });
    stage({ verbs: verbs({ forgetMailbox }), ground: ground() });
    await settle();
    press(words(O.restart));
    await settle();
    const asked = question(O.restart);
    expect(focused()).toBe(within(asked).getByRole("button", { name: words(O.restartKeep) }));

    fireEvent.click(within(asked).getByRole("button", { name: words(O.restartForget) }));
    await settle();
    expect(forgetMailbox).toHaveBeenCalledTimes(1);
    const prompt = screen.getByRole("dialog", { name: "the second factor" });
    const cancel = within(prompt).getByRole("button", { name: "cancel" });
    cancel.focus();
    /* The prompt stands, asked last: nothing takes the keys out of it. */
    await settle();
    expect(focused()).toBe(cancel);

    fireEvent.click(cancel);
    await settle();
    expect(screen.queryByRole("dialog", { name: "the second factor" })).toBeNull();
    expect(question(O.restart).contains(focused())).toBe(true);
    expect(stepForm().contains(focused())).toBe(false);
    expect(forgetMailbox).toHaveBeenCalledTimes(1);
  });
});

describe("how far the run is: the kit's dots, said as one sentence", () => {
  /** The catalogue's sentence for a phase, with the step's number and the walk's length read back. */
  const said = (phase: string): RegExp =>
    new RegExp(
      `^${O.railSaid.replace("{n}", "(\\d+)").replace("{total}", "(\\d+)").replace("{phase}", phase)}(?:, \\d+ of \\d+)?$`,
    );
  const place = (phase: string): { n: number; total: number } => {
    const [, n, total] = said(phase).exec(
      screen.getByRole("img", { name: said(phase) }).getAttribute("aria-label")!,
    )!;
    return { n: Number(n), total: Number(total) };
  };

  it("names the step's place in the walk and its phase in one sentence, and moves with the walk", async () => {
    stage({ verbs: verbs(), ground: ground() });
    await settle();
    const organize = place(O.rail_organize);
    fireEvent.click(screen.getByRole("button", { name: O.windowYear }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: words(O.win90) }));
    await settle();
    expect(place(O.rail_organize)).toEqual(organize);
    expect(screen.queryByRole("list", { name: O.rail_mailbox })).toBeNull();
  });

  it("shows the whole setup counter and says the screen count within the mailbox phase", async () => {
    stage({ verbs: verbs(), ground: ground({ rows: [] }), connect: fakeDoor().door });
    await settle();
    press(words(O.welcomeStart));
    await settle();
    expect(screen.getByText("2/5")).toBeTruthy();
    expect(
      screen.getByRole("img", { name: new RegExp(`^Step 2 of 5, ${O.rail_mailbox}, 1 of 3$`) }),
    ).toBeTruthy();
  });

  it("counts the two stages of a mailbox added later, never a screen as if it were a stage", async () => {
    const v = verbs();
    const s = stage({
      verbs: v,
      ground: ground({
        rows: [],
        account: { onboardingCompletedAt: new Date(Date.UTC(2026, 10, 1)).toISOString() },
      }),
      at: "#/first-run/add",
      connect: fakeDoor().door,
    });
    await settle();
    expect(place(O.rail_mailbox)).toEqual({ n: 1, total: 2 });
    expect(screen.getByText("1/2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: O.back }));
    expect(s.address.writes.at(-1)?.next).toBe("#/settings/mailboxes");
    expect(v.complete).not.toHaveBeenCalled();
  });
});

/**
 * SEVERAL MAILBOXES CONNECTED BEFORE AGREEING ARE NAMED ON ONE SCREEN. One Agree writes each mailbox's own consent,
 * while a mailbox added later or a re-run keeps its own agreement.
 */
describe("a first run over several connected mailboxes", () => {
  const SECOND: FirstRunRow = { ...MAILBOX, id: id("mbx-2"), address: "post@berghof.example" };
  const THIRD: FirstRunRow = { ...MAILBOX, id: id("mbx-3"), address: "third@atelier.example" };
  const organizing = (): boolean => heading().includes(O.organizeLast.split("<window>")[0]!.trim());
  beforeEach(resetDecisionAskedForTests);

  it("one Agree organizes every connected mailbox with its own call", async () => {
    const v = verbs();
    const s = stage({
      verbs: v,
      ground: ground({ rows: [MAILBOX, SECOND, THIRD] }),
      at: "#/first-run?mailbox=mbx-2",
    });
    await settle();
    expect(document.body.textContent).toContain(SECOND.address);
    expect(document.body.textContent).toContain(MAILBOX.address);
    expect(document.body.textContent).toContain(THIRD.address);
    press(words(O.agree));
    await settle();
    expect(v.organize.mock.calls.map(([mailboxId]) => mailboxId)).toEqual(["mbx-1", "mbx-2", "mbx-3"]);
    expect(v.organize.mock.calls.map(([, body]) => body)).toEqual([
      { screening: { dormancyDays: 365, scope: "window" }, intent: "join" },
      { screening: { dormancyDays: 365, scope: "window" }, intent: "join" },
      { screening: { dormancyDays: 365, scope: "window" }, intent: "join" },
    ]);
    expect(s.address.read()).toBe("#/first-run?mailbox=mbx-2");
    expect(heading()).toContain(O.aiSay.split("<on>")[0]!.trim());
  });

  it("a mailbox still being read says its count is one so far, and the page says that reading goes on", async () => {
    const read = { letters: 64, senders: 12, total: 64, complete: true };
    const v = verbs({ countDecision: async (box) => ({ ...read, mirrored: box === "mbx-1" }) });
    stage({ verbs: v, ground: ground({ rows: [MAILBOX, SECOND] }), at: "#/first-run?mailbox=mbx-1" });
    await settle();
    const count = (address: string) => screen.getByRole("group", { name: address }).textContent;
    expect(count(SECOND.address)).toContain("64 messages from new senders so far");
    expect(count(MAILBOX.address)).not.toContain("so far");
    expect(screen.getByText(O.stillReading)).toBeTruthy();
  });

  it.each([0, 5])(
    "one Agree for two mailboxes still being read says that later mail goes along, with %i found so far",
    async (letters) => {
      const senders = letters === 0 ? 0 : 2;
      const v = verbs({
        countDecision: async () => ({ letters, senders, total: letters, complete: true, mirrored: false }),
      });
      stage({ verbs: v, ground: ground({ rows: [MAILBOX, SECOND] }), at: "#/first-run?mailbox=mbx-1" });
      await settle();
      expect(document.body.textContent).toContain("Mail it reads after you agree goes to the Screener too.");
      expect(v.organize).not.toHaveBeenCalled();
      press(words(O.agree));
      await settle();
      expect(v.organize.mock.calls.map(([mailboxId]) => mailboxId)).toEqual(["mbx-1", "mbx-2"]);
    },
  );

  it("says the same in German", () => {
    expect(mailboxesDe.onboarding.stillReading).toMatch(
      /nach deiner Zustimmung liest, kommt ebenfalls in den Screener/u,
    );
  });

  it("a mailbox with its answer, or one another organizer holds, is not asked by the run", async () => {
    const v = verbs();
    const decided = { ...SECOND, id: id("mbx-3"), organizeConsentedAt: "2026-11-01T00:00:00Z" };
    const held: FirstRunRow = {
      ...SECOND,
      id: id("mbx-4"),
      organizerRole: "reader",
      organizedBy: { kind: "desktop", name: "Studio", since: null },
    };
    const s = stage({
      verbs: v,
      ground: ground({ rows: [MAILBOX, decided, held] }),
      at: "#/first-run?mailbox=mbx-1",
    });
    await settle();
    press(words(O.agree));
    await settle();
    expect(v.organize.mock.calls.map(([mailboxId]) => mailboxId)).toEqual(["mbx-1"]);
    expect(s.address.read()).toBe("#/first-run?mailbox=mbx-1");
  });

  it("one nobody agreed to organize is asked, also where the server calls this install its reader", async () => {
    const v = verbs();
    const undecided: FirstRunRow = { ...SECOND, organizerRole: "reader", organizedBy: null };
    const s = stage({
      verbs: v,
      ground: ground({ rows: [MAILBOX, undecided] }),
      at: "#/first-run?mailbox=mbx-1",
    });
    await settle();
    press(words(O.agree));
    await settle();
    expect(v.organize.mock.calls.map(([mailboxId]) => mailboxId)).toEqual(["mbx-1", "mbx-2"]);
    expect(s.address.read()).toBe("#/first-run?mailbox=mbx-1");
  });

  it("a re-run asks about its own mailbox and no other", async () => {
    const v = verbs();
    const s = stage({
      verbs: v,
      ground: ground({ rows: [MAILBOX, SECOND], account: { onboardingCompletedAt: "2026-11-02T00:00:00Z" } }),
      at: "#/first-run/again?mailbox=mbx-2",
    });
    await settle();
    press(words(O.agree));
    await settle();
    expect(v.organize.mock.calls.map(([mailboxId]) => mailboxId)).toEqual(["mbx-2"]);
    expect(s.address.read()).toBe("#/first-run/again?mailbox=mbx-2");
  });

  it("a refused Agree stays on its mailbox", async () => {
    const v = verbs({ organize: async () => "pending" });
    const s = stage({
      verbs: v,
      ground: ground({ rows: [MAILBOX, SECOND] }),
      at: "#/first-run?mailbox=mbx-2",
    });
    await settle();
    press(words(O.agree));
    await settle();
    expect(s.address.read()).toBe("#/first-run?mailbox=mbx-2");
  });
});

describe("resuming mailbox setup", () => {
  function pickShortWindow() {
    fireEvent.click(screen.getByRole("button", { name: O.windowYear }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: words(O.win90) }));
  }

  it("keeps the unconfirmed organizing window through a reload, and clears it on Close setup", async () => {
    const write = verbs();
    const options = { ground: ground(), verbs: write };
    const before = stage(options);
    pickShortWindow();
    const preview = heading();
    expect(preview).toContain(O.win90);
    const at = before.address.read();
    cleanup();

    stage({ ...options, at });
    expect(write.organize).not.toHaveBeenCalled();
    expect(heading()).toBe(preview);
    press(words(O.cancel));
    const dialog = screen.getByRole("dialog", { name: O.cancel });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: words(O.cancelConfirm) }));
    });
    cleanup();

    stage({ ...options, at });
    expect(heading()).toContain(O.windowYear);
    expect(write.organize).not.toHaveBeenCalled();
  });

  it("goes back to the mailbox chooser from a targeted rerun", () => {
    const first = { ...MAILBOX, id: id("first"), address: "first@example.invalid" };
    const second = { ...MAILBOX, id: id("second"), address: "second@example.invalid" };
    const write = verbs();
    const { address } = stage({
      at: "#/first-run/again",
      ground: ground({
        rows: [first, second],
        account: { onboardingCompletedAt: new Date(Date.UTC(2026, 10, 1)).toISOString() },
      }),
      verbs: write,
    });

    expect(heading()).toBe(O.chooseTitle);
    fireEvent.click(screen.getByRole("button", { name: first.address }));
    pickShortWindow();
    fireEvent.click(screen.getByRole("button", { name: O.back }));
    expect(heading()).toBe(O.chooseTitle);
    fireEvent.click(screen.getByRole("button", { name: second.address }));
    expect(address.read()).toContain("mailbox=second");
    expect(heading()).toContain(O.windowYear);
    fireEvent.click(screen.getByRole("button", { name: O.back }));
    fireEvent.click(screen.getByRole("button", { name: first.address }));
    expect(heading()).toContain(O.windowYear);
    expect(write.organize).not.toHaveBeenCalled();
  });

  it("shows Organize as step three of the whole setup after the join handoff", () => {
    stage({ ground: ground(), verbs: verbs(), door: "selfhost" });
    const progress = screen.getByRole("img", { name: /^Step .*Organize/ });
    expect(progress.getAttribute("aria-label")).toMatch(/^Step 3 of 5, Organize/);
    expect(progress.previousElementSibling?.textContent).toBe("3/5");
  });
});
