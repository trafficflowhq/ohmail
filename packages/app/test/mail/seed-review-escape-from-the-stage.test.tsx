/** @vitest-environment jsdom */
/**
 * THE REVIEW'S ESCAPE WHEREVER THE KEYS REST. The page hears Escape as Not now, but the focus can lie on the stage
 * around the page (`.fr-stage`), and there every press was dead. While the review stands, one Escape is Not now from
 * the stage itself too: said once per press, a held repeat never acts, words in the Find field go first, and a
 * confirmation in progress is left alone. A setup step that is not the review keeps its own Escape.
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
  const read = vi.fn(() => new Promise<unknown>((answer) => pending.push(answer)));
  const wire = { read, confirm: vi.fn(async () => ({})) } as unknown as SeedReviewWire;
  return {
    wire,
    read,
    answer: async (v: unknown) => {
      expect(pending).toHaveLength(1);
      await act(async () => pending.shift()!(v));
      await answered();
    },
  };
}
const SOMEONE = {
  candidates: [
    { address: "cedar@lichtgrat.example", name: null, messages: 3, fresh: true },
    { address: "birch@lichtgrat.example", name: null, messages: 1, fresh: true },
  ],
  excluded: [],
  scannedMessages: 4,
  truncated: false,
};

function mount(seed: SeedReviewWire, at = "#/ohbox") {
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
      consent: { state: async () => OWED } as unknown as ConsentWire,
      firstRun: VERBS,
      seedReview: seed,
    },
    address: fakeAddress(at),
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
/** The element the focus lies on in the running app: the stage around the review's page. */
const onTheStage = () => {
  const found = stage();
  expect(found).not.toBeNull();
  return found!;
};

async function openReview(seed: ReturnType<typeof heldReads>) {
  fireEvent.click(screen.getByRole("button", { name: "Review them" }));
  await answered();
  await seed.answer(SOMEONE);
  await screen.findByRole("button", { name: "Not now" });
}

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

describe("Escape from the stage around the review", () => {
  it("the review stands and the keys rest on the stage: one Escape is Not now, nothing confirmed", async () => {
    const seed = heldReads();
    mount(seed.wire);
    await answered();
    await openReview(seed);
    fireEvent.keyDown(onTheStage(), { key: "Escape" });
    await answered();
    expect(stage()).toBeNull();
    expect(seed.wire.confirm).not.toHaveBeenCalled();
  });

  it("on the first answer and on a row's tick, one press says Not now once and confirms nothing", async () => {
    const seed = heldReads();
    mount(seed.wire);
    await answered();
    await openReview(seed);
    fireEvent.keyDown(screen.getByRole("button", { name: "Let 2 into Ohbox" }), { key: "Escape" });
    await answered();
    expect(stage()).toBeNull();
    expect(seed.wire.confirm).not.toHaveBeenCalled();
    cleanup();
    const other = heldReads();
    mount(other.wire);
    await answered();
    await openReview(other);
    fireEvent.keyDown(screen.getByRole("checkbox", { name: /cedar/ }), { key: "Escape" });
    await answered();
    expect(stage()).toBeNull();
    expect(other.wire.confirm).not.toHaveBeenCalled();
  });

  it("words in the Find field: the first Escape takes the words back, the next closes the review", async () => {
    const seed = heldReads();
    mount(seed.wire);
    await answered();
    await openReview(seed);
    const box = screen.getByRole("textbox", { name: "Find someone by name, address or domain" });
    fireEvent.change(box, { target: { value: "birch" } });
    fireEvent.keyDown(onTheStage(), { key: "Escape" });
    await answered();
    expect((box as HTMLInputElement).value).toBe("");
    expect(stage()).not.toBeNull();
    fireEvent.keyDown(onTheStage(), { key: "Escape" });
    await answered();
    expect(stage()).toBeNull();
    expect(seed.wire.confirm).not.toHaveBeenCalled();
  });

  it("a held repeat closes nothing; the next true press still does", async () => {
    const seed = heldReads();
    mount(seed.wire);
    await answered();
    await openReview(seed);
    fireEvent.keyDown(onTheStage(), { key: "Escape", repeat: true });
    await answered();
    expect(stage()).not.toBeNull();
    expect(seed.wire.confirm).not.toHaveBeenCalled();
    fireEvent.keyDown(onTheStage(), { key: "Escape" });
    await answered();
    expect(stage()).toBeNull();
  });

  it("a setup step that is not the review keeps its Escape: on the stage it stays as it was", async () => {
    const seed = heldReads();
    mount(seed.wire, "#/first-run");
    await answered();
    const said = screen.getByRole("heading", { level: 1 })?.textContent ?? null;
    expect(said).not.toBeNull();
    fireEvent.keyDown(onTheStage(), { key: "Escape" });
    await answered();
    expect(stage()).not.toBeNull();
    expect(screen.getByRole("heading", { level: 1 })?.textContent ?? null).toBe(said);
    expect(seed.wire.confirm).not.toHaveBeenCalled();
  });
});
