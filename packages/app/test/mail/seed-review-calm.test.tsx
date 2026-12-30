/** @vitest-environment jsdom */
/**
 * After the first review, newly imported Sent mail is handled silently. Settings can reopen the review.
 * The list puts the choices above the candidates, and either Escape or Not now closes it without confirming.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OhmailEngine } from "@ohmail/client-engine";
import type { MailboxFacts } from "@ohmail/app-logic/mail-state/mail-state";
import { resetDecisionAskedForTests } from "@ohmail/app-logic/mailboxes/first-run/decision-asked";
import { useSeedOfferHere } from "@ohmail/app-logic/mailboxes/first-run/seed-offer";
import type { FrameHost, PlaceEntry } from "../../src/frame/contract.js";
import { Frame } from "../../src/frame/Frame.js";
import { NONE, type ConsentWire, type FirstRunWire, type SeedReviewWire } from "../../src/host/index.js";
import { MailGround, mailStages } from "../../src/mail/index.js";
import { TextProvider } from "../../src/text/index.js";
import screener from "../../messages/screener.en.json" with { type: "json" };
import { WORDS as SETUP_WORDS } from "../mailboxes/connect/support.js";
import { fakeMail, WORDS as MAIL_WORDS } from "../reader/support/mail.js";
import { fakeHost } from "../support/fake-host.js";
import { fakeAddress } from "../support/fake-window.js";

const MESSAGES = { ...MAIL_WORDS.en, ...SETUP_WORDS, ...screener } as never;
const answered = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await act(async () => {});
};

/** A place where the person writes, and the door Settings offers back to the review. */
function Writing() {
  const offer = useSeedOfferHere();
  return (
    <div>
      <input aria-label="Subject" />
      <p>{offer?.owed ? "the review is owed" : "nothing is owed"}</p>
      <button type="button" onClick={() => offer?.reopen()}>
        Review them
      </button>
    </div>
  );
}
const WRITE: PlaceEntry = { id: "ohbox", body: "ohbox", rail: null, panes: { kind: "wide", Wide: Writing } };

const MAILBOX: MailboxFacts = {
  id: "mbx-1",
  address: "mbx-1@lichtgrat.example",
  status: "active",
  errorCode: null,
  disabledReason: null,
  syncBlockedReason: null,
  syncBlockedSince: null,
  lastSyncAt: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  organizerRole: "organizer",
  organizedBy: null,
  organizerChecked: true,
  organizeConsentedAt: "2026-11-02T00:00:00.000Z",
  initialImportCompletedAt: "2026-11-20T00:00:00.000Z",
};
/** The review was answered before the mailbox's sent mail finished importing. */
const OWED = {
  seedConfirmedAt: "2026-11-10T00:00:00.000Z",
  dormancyDays: 60,
  blockRemoteImagesAt: null,
  loadTrackingPixelsAt: null,
  onboardingCompletedAt: null,
  screeningBaselineAt: null,
};
/** Setup is done and the review was never answered: its first offer. */
const FIRST = { ...OWED, seedConfirmedAt: null, onboardingCompletedAt: "2026-11-02T00:00:00.000Z" };
const VERBS = {
  ai: "unset",
  probe: () => new Promise(() => {}),
  connect: () => new Promise(() => {}),
  organize: vi.fn(async () => "stored"),
  complete: vi.fn(async () => {}),
  setAiEnabled: vi.fn(async () => {}),
  probeReason: () => null,
  probeMessage: () => null,
} as unknown as FirstRunWire;
const STAGES = mailStages({ firstRun: { factor: NONE, pair: NONE, aiProvider: NONE, calendar: NONE } });

/** The review's wire, each read held until the case answers it. */
function heldReads() {
  const pending: Array<(value: unknown) => void> = [];
  const failing: Array<(why: Error) => void> = [];
  const read = vi.fn(
    () =>
      new Promise<unknown>((answer, fail) => {
        pending.push(answer);
        failing.push(fail);
      }),
  );
  const wire = { read, confirm: vi.fn(async () => ({})) } as unknown as SeedReviewWire;
  return {
    wire,
    read,
    refuse: async () => {
      expect(pending).toHaveLength(1);
      await act(async () => failing.at(-1)!(new Error("no answer")));
      pending.length = 0;
      await answered();
    },
    answer: async (v: unknown) => {
      expect(pending).toHaveLength(1);
      await act(async () => pending.shift()!(v));
      await answered();
    },
  };
}
const SOMEONE = {
  candidates: [
    { address: "ben@lichtgrat.example", name: "Ben Arnold", messages: 3, fresh: true },
    { address: "ida@lichtgrat.example", name: "Ida Brun", messages: 1, fresh: true },
  ],
  excluded: [],
  scannedMessages: 4,
  truncated: false,
};

function mount(seed: SeedReviewWire, consent: typeof OWED | typeof FIRST = OWED) {
  const mail = fakeMail([]);
  const engine = { ...mail.engine, storeCoverage: () => ({ state: "unknown" }) } as unknown as OhmailEngine;
  const made = fakeHost({
    engine,
    service: "self",
    scope: "acct-1",
    places: { ohbox: WRITE },
    stages: STAGES,
    above: MailGround,
    mailboxes: async () => [MAILBOX],
    wires: {
      consent: { state: async () => consent } as unknown as ConsentWire,
      firstRun: VERBS,
      seedReview: seed,
    },
    address: fakeAddress("#/ohbox"),
  });
  const host: FrameHost = {
    ...made.host,
    capabilities: { ...made.host.capabilities, firstRunDoor: "cloud" },
  };
  render(
    <TextProvider locale="en" messages={MESSAGES} timeZone="UTC">
      <Frame host={host} />
    </TextProvider>,
  );
}
const stage = () => screen.queryByRole("dialog");
const subject = () => screen.getByRole("textbox", { name: "Subject" });
/** The box the person types into: never made inert under them (a browser drops the focus of an inert box). */
const boxIsLive = () => subject().closest("[inert]") === null;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetDecisionAskedForTests();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The notice in the frame's one slot, by what it says. */
const notice = (says = "2 people you wrote to") =>
  screen.queryAllByRole("status").find((n) => n.textContent?.includes(says)) ?? null;
async function reopenReview(seed: ReturnType<typeof heldReads>) {
  expect(seed.read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Review them" }));
  await answered();
  await seed.answer(SOMEONE);
  await screen.findByRole("button", { name: "Not now" });
}

describe("the review after it was answered", () => {
  it("imports more Sent mail quietly and leaves the box being typed into live", async () => {
    const seed = heldReads();
    mount(seed.wire);
    subject().focus();
    fireEvent.change(subject(), { target: { value: "Plans for Friday" } });
    await answered();
    expect(stage()).toBeNull();
    expect(boxIsLive()).toBe(true);
    expect(document.activeElement).toBe(subject());
    expect(subject()).toHaveProperty("value", "Plans for Friday");
    expect(seed.read).not.toHaveBeenCalled();
    expect(notice()).toBeNull();
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
  });

  it("Review opens the list, its answers standing before the list, saying what letting in means", async () => {
    const seed = heldReads();
    mount(seed.wire);
    await answered();
    await reopenReview(seed);
    expect(stage()).not.toBeNull();
    const letIn = screen.getByRole("button", { name: "Let 2 into Ohbox" });
    const later = screen.getByRole("button", { name: "Not now" });
    const ben = screen.getByRole("checkbox", { name: /Ben Arnold/ });
    /* The answers come first in the page: the list stands under them, never the other way round. */
    expect(letIn.compareDocumentPosition(ben) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(later.compareDocumentPosition(ben) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      screen.getByText(
        "You wrote to these people. Their mail goes straight to your Ohbox instead of the Screener.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Not now: they stay in the Screener for now.")).toBeTruthy();
    /* The count on the button follows the ticks. */
    fireEvent.click(ben);
    expect(screen.getByRole("button", { name: "Let 1 into Ohbox" })).toBeTruthy();
    /* The field narrows the list by domain, name or address. */
    fireEvent.change(screen.getByRole("textbox", { name: "Find someone by name, address or domain" }), {
      target: { value: "ida" },
    });
    expect(screen.queryByRole("checkbox", { name: /Ben Arnold/ })).toBeNull();
    expect(screen.getByRole("checkbox", { name: /Ida Brun/ })).toBeTruthy();
  });

  it("Escape on the list is Not now, and a reload does not bring the notice back", async () => {
    const seed = heldReads();
    mount(seed.wire);
    await answered();
    await reopenReview(seed);
    fireEvent.keyDown(screen.getByRole("button", { name: "Let 2 into Ohbox" }), { key: "Escape" });
    await answered();
    expect(stage()).toBeNull();
    expect(notice()).toBeNull();
    expect(seed.wire.confirm).not.toHaveBeenCalled();
    cleanup();
    mount(seed.wire);
    await answered();
    expect(stage()).toBeNull();
    expect(notice()).toBeNull();
    expect(screen.getByText("nothing is owed")).toBeTruthy();
  });

  it("Not now leaves the people undecided and the review available from Settings", async () => {
    const seed = heldReads();
    mount(seed.wire);
    await answered();
    await reopenReview(seed);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await answered();
    expect(notice()).toBeNull();
    expect(stage()).toBeNull();
    expect(seed.wire.confirm).not.toHaveBeenCalled();
    cleanup();
    mount(seed.wire);
    await answered();
    expect(notice()).toBeNull();
    expect(stage()).toBeNull();
    expect(seed.read).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Review them" }));
    await answered();
    expect(seed.read).toHaveBeenCalledTimes(2);
  });
});

describe("the first review, whose read answers some time after the app opened", () => {
  it("takes the screen where nobody is writing, and typing on it leaves it standing", async () => {
    const seed = heldReads();
    mount(seed.wire, FIRST);
    await answered();
    expect(stage()).toBeNull();
    await seed.answer(SOMEONE);
    await screen.findByRole("button", { name: "Let 2 into Ohbox" });
    const find = screen.getByRole("textbox", { name: "Find someone by name, address or domain" });
    find.focus();
    fireEvent.change(find, { target: { value: "ida" } });
    await answered();
    expect(screen.getByRole("checkbox", { name: /Ida Brun/ })).toBeTruthy();
    expect(notice()).toBeNull();
  });

  it("leaves the box being typed into live, and waits as a notice that opens it", async () => {
    const seed = heldReads();
    mount(seed.wire, FIRST);
    await answered();
    subject().focus();
    fireEvent.change(subject(), { target: { value: "Plans for Fri" } });
    await seed.answer(SOMEONE);
    expect(stage()).toBeNull();
    expect(boxIsLive()).toBe(true);
    expect(document.activeElement).toBe(subject());
    /* Done with the words, the person still finds a notice, not a stage that waited for them to stop. */
    subject().blur();
    await answered();
    expect(stage()).toBeNull();
    expect(notice()).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    await screen.findByRole("button", { name: "Let 2 into Ohbox" });
    expect(notice()).toBeNull();
  });

  it("a read that failed while they wrote says nothing, and the next start asks again", async () => {
    const seed = heldReads();
    mount(seed.wire, FIRST);
    await answered();
    subject().focus();
    await seed.refuse();
    expect(stage()).toBeNull();
    expect(boxIsLive()).toBe(true);
    expect(notice("wrote to")).toBeNull();
    cleanup();
    mount(seed.wire, FIRST);
    await answered();
    await seed.answer(SOMEONE);
    await screen.findByRole("button", { name: "Let 2 into Ohbox" });
  });

  it("Not now on that notice puts the review off as it does on the list", async () => {
    const seed = heldReads();
    mount(seed.wire, FIRST);
    await answered();
    subject().focus();
    await seed.answer(SOMEONE);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await answered();
    expect(notice()).toBeNull();
    expect(stage()).toBeNull();
    expect(screen.getByText("nothing is owed")).toBeTruthy();
    expect(seed.wire.confirm).not.toHaveBeenCalled();
  });
});
