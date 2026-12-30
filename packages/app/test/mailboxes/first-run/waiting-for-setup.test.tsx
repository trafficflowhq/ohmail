/** @vitest-environment jsdom */
/**
 * SETTING UP A MAILBOX NEVER SHOWS AN EMPTY PAGE: while the account's mailboxes and its consent row are both still
 * unanswered the stage holds the loading sign of a late view (its own delay, its own words) and draws no step; once
 * both answers are there the sign is gone and the step the account's rows name stands. A boot cache is no answer.
 */
import type { OhmailEngine } from "@ohmail/client-engine";
import type { MailboxFacts } from "@ohmail/app-logic/mail-state";
import { CONSENT_BOOT_SCOPE } from "@ohmail/app-logic/consent/consent-state";
import { resetDecisionAskedForTests } from "@ohmail/app-logic/mailboxes/first-run/decision-asked";
import { writeBootCache } from "@ohmail/app-logic/session/boot-cache";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import frameEn from "../../../messages/frame.en.json" with { type: "json" };
import writeEn from "../../../messages/write.en.json" with { type: "json" };
import { Frame } from "../../../src/frame/Frame.js";
import type { ConsentWire, FirstRunWire, HostReads } from "../../../src/host/index.js";
import { NONE } from "../../../src/host/index.js";
import { MailGround, mailStages, type MailStageParts } from "../../../src/mail/index.js";
import { TextProvider } from "../../../src/text/index.js";
import { fakeMail, WORDS as MAIL_WORDS } from "../../reader/support/mail.js";
import { fakeHost } from "../../support/fake-host.js";
import { fakeAddress } from "../../support/fake-window.js";
import { O, WORDS } from "../connect/support.js";

const MESSAGES = { ...MAIL_WORDS.en, ...writeEn, ...WORDS } as never;
const LOADING = frameEn.viewError.loading;
const SCOPE = "acct-1";
const settle = (): Promise<void> => act(async () => {});
/** The ground's reads answer over a few turns; the stage's code arrives by a lazy import. */
const settled = async (): Promise<void> => {
  await settle();
  await settle();
  await settle();
  await settle();
  await settle();
  await settle();
};
/** The stage's page title, or nothing where no step is drawn. */
const title = (): string | null => screen.queryByRole("heading", { level: 1 })?.textContent ?? null;
/** The loading words on screen. */
const loadingWords = (): HTMLElement[] => screen.queryAllByText(LOADING);

/** One mailbox as the account's mail state reads it, nobody asked about organizing it yet. */
const mailbox = (raw: string): MailboxFacts => ({
  id: raw,
  address: `${raw}@lichtgrat.example`,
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
  organizeConsentedAt: null,
  initialImportCompletedAt: null,
});

/** The consent row as the account's server answers it: setup never left, nothing stored of the window. */
const CONSENT = {
  seedConfirmedAt: "2026-11-01T00:00:00.000Z",
  dormancyDays: 60,
  blockRemoteImagesAt: null,
  loadTrackingPixelsAt: null,
  onboardingCompletedAt: null,
  screeningBaselineAt: null,
};
const consentOf = (answer: (() => Promise<unknown>) | "never"): ConsentWire =>
  ({ state: () => (answer === "never" ? new Promise(() => undefined) : answer()) }) as unknown as ConsentWire;

const verbsOf = (): FirstRunWire => ({
  ai: "unset",
  probeMessage: () => null,
  organize: async () => "stored",
  complete: async () => {},
  setAiEnabled: async () => {},
});

const PARTS: MailStageParts = { firstRun: { factor: NONE, pair: NONE, aiProvider: NONE, calendar: NONE } };
/** Made once, as a host makes them. Its code is brought before any case, so the only loading sign a held case can
 * hold is the stage's own, never the view's while its code still travels. */
const STAGES = mailStages(PARTS);

beforeAll(async () => {
  await (STAGES.firstRun.Body as { preload: () => Promise<void> }).preload();
});

function seated(o: { readonly mailboxes: HostReads["mailboxes"]; readonly consent: ConsentWire }): void {
  const mail = fakeMail([]);
  const engine = { ...mail.engine, storeCoverage: () => ({ state: "unknown" }) } as unknown as OhmailEngine;
  const made = fakeHost({
    engine,
    service: "self",
    scope: SCOPE,
    stages: STAGES,
    above: MailGround,
    mailboxes: o.mailboxes,
    wires: { consent: o.consent, firstRun: verbsOf(), connect: NONE },
    address: fakeAddress("#/first-run"),
  });
  render(
    <TextProvider locale="en" messages={MESSAGES} timeZone="UTC">
      <Frame host={{ ...made.host, capabilities: { ...made.host.capabilities, firstRunDoor: "cloud" } }} />
    </TextProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetDecisionAskedForTests();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the stage while the account's answers are held", () => {
  it("with the mailbox answer held, the stage holds a status with the loading words and no step", async () => {
    seated({ mailboxes: () => new Promise(() => undefined), consent: consentOf("never") });
    await settled();
    expect(title()).toBeNull();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(loadingWords()).toHaveLength(1);
    expect(loadingWords()[0]!.closest('[role="status"]')).not.toBeNull();
    expect(title()).toBeNull();
  });

  it("with the live consent answer held while a cached one is there, the same: a boot cache is no answer", async () => {
    writeBootCache(CONSENT_BOOT_SCOPE, SCOPE, {
      v: 1,
      seedConfirmedAt: "2026-11-01T00:00:00.000Z",
      dormancyDays: 365,
      screeningBaselineAt: "2026-11-02T00:00:00.000Z",
      foldersEnabledAt: null,
    });
    seated({ mailboxes: async () => [mailbox("mbx-1")], consent: consentOf("never") });
    await settled();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(loadingWords()).toHaveLength(1);
    expect(title()).toBeNull();
  });

  it("with both answers, the loading sign is gone and the step's heading stands once", async () => {
    seated({
      mailboxes: async () => [mailbox("mbx-1")],
      consent: consentOf(async () => CONSENT),
    });
    await settled();
    expect(loadingWords()).toHaveLength(0);
    const heads = screen.getAllByRole("heading", { level: 1 });
    expect(heads).toHaveLength(1);
    expect(heads[0]!.textContent).toContain(O.organizeLast.split("<window>")[0]!.trim());
  });

  it("with both answers at once, no loading sign at any time: the sign never stands", async () => {
    seated({
      mailboxes: async () => [mailbox("mbx-1")],
      consent: consentOf(async () => CONSENT),
    });
    await settled();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(loadingWords()).toHaveLength(0);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });
});
