/** @vitest-environment jsdom */
/**
 * SETTINGS' MAILBOXES SECTION, SEATED ON THE MAIL GROUND. The frame stands over a host that hands `MailGround` above
 * the panes, the mail's Settings made by its one line (`mailSettings`) and the mail's stages, as every browser entry
 * hands them; the section reads the ground's own mail state and the frame's engine. What it asks of the pane's wire, of
 * the connect form's wire and of the first run's verbs is read off the doubles; what it says is the catalogue's.
 *
 * Held here: the rows are the pane's wire's, the count the ground's; a host with no wire draws nothing and asks
 * nothing; an edit's password goes to the opened mailbox alone and nowhere else; a removal sends nothing before the
 * person's choice and sends it once, for the row it was opened on; a take-over is sent only after its own press, once,
 * and a second factor asked for it sends the same press once more; another account under the same frame meets
 * nothing of the first; the notices of the section are said in the frame's slot and answered once.
 */
import type { EngineMessage } from "@ohmail/wire";
import { act, cleanup, configure, fireEvent, render, screen, within } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OhmailEngine } from "@ohmail/client-engine";
import { useMailState, type MailboxFacts } from "@ohmail/app-logic/mail-state";
import type { Answered } from "@ohmail/app-logic/mailboxes/connect/types";
import type { OrganizeAnswer } from "@ohmail/app-logic/mailboxes/pane/types";
import type { AccountPaneParts } from "../../../src/account/account/pane.js";
import type { FrameHost, PlaceEntry } from "../../../src/frame/contract.js";
import { Frame } from "../../../src/frame/Frame.js";
import {
  NONE,
  type ConnectWire,
  type ConsentWire,
  type FirstRunWire,
  type GapLettersWire,
  type MailboxesWire,
  type None,
  type OrganizerNoticeWire,
} from "../../../src/host/index.js";
import {
  MailGround,
  mailSettings,
  mailStages,
  NO_PANE_PARTS,
  type MailStageParts,
} from "../../../src/mail/index.js";
import type { FactorAsk, FactorSlot } from "../../../src/mailboxes/connect/contract.js";
import { mailboxesNotices, type MailboxesParts } from "../../../src/mailboxes/index.js";
import { TextProvider } from "../../../src/text/index.js";
import accountEn from "../../../messages/account.en.json" with { type: "json" };
import accountOwnEn from "../../../messages/account-account.en.json" with { type: "json" };
import frameEn from "../../../messages/frame.en.json" with { type: "json" };
import mailboxesEn from "../../../messages/mailboxes.en.json" with { type: "json" };
import settingsEn from "../../../messages/settings.en.json" with { type: "json" };
import menuEn from "../../../messages/settings-menu.en.json" with { type: "json" };
import { fakeMail, WORDS as MAIL_WORDS } from "../../reader/support/mail.js";
import { fakeHost } from "../../support/fake-host.js";
import { fakeAddress } from "../../support/fake-window.js";
import { MARKER, O, REFUSED_PASSWORD, fakeDoor, later, type Call } from "../connect/support.js";
import { A, B, M, WINDOW_CLOSED, factorButtons, fakePane, id, ok, refusal, row } from "./support.js";

const MESSAGES = {
  ...MAIL_WORDS.en,
  sync: frameEn.sync,
  ...accountEn,
  ...accountOwnEn,
  ...menuEn,
  settings: settingsEn.settings,
  ...mailboxesEn,
} as never;
/* The pages load their code on first use, which takes longer than the queries' own second on a busy machine. */
configure({ asyncUtilTimeout: 15_000 });
const settle = (): Promise<void> => act(async () => {});
/** The ground's reads and the pane's answer over a few turns. */
const answered = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await settle();
};
const words = (text: string): RegExp => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
const press = (name: string | RegExp): void => void fireEvent.click(screen.getByRole("button", { name }));
const named = (address: string): RegExp => new RegExp(address.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
/** The section's own column, Settings' reading sheet: the rail's foot names an address too. */
const section = () => within(screen.getByRole("region", { name: settingsEn.settings.title }));
const rowOf = (address: string): HTMLElement => section().getByRole("button", { name: named(address) });
const ALLOWED = ok({ emailVerified: true, access: null });
const SCOPE = "acct-1";

/** The section's head: its name, and the count Settings says beside it. */
function head(): { name: string | null; count: string | null } {
  const title = screen.queryByRole("heading", { level: 1, name: settingsEn.settings.mailboxes });
  const line = title?.closest("header")?.textContent ?? null;
  return {
    name: title?.textContent ?? null,
    count: line === null ? null : line.slice(title!.textContent!.length),
  };
}

/** One mailbox as the account's mail state reads it: connected and organized here unless the case says otherwise. */
const fact = (raw: string, address: string, over: Partial<MailboxFacts> = {}): MailboxFacts => ({
  id: raw,
  address,
  status: "active",
  errorCode: null,
  disabledReason: null,
  syncBlockedReason: null,
  syncBlockedSince: null,
  lastSyncAt: "2026-11-16T08:58:00.000Z",
  createdAt: "2026-11-01T08:00:00.000Z",
  organizerRole: "organizer",
  organizedBy: null,
  organizerChecked: true,
  organizeConsentedAt: "2026-11-01T08:05:00.000Z",
  initialImportCompletedAt: "2026-11-01T09:00:00.000Z",
  ...over,
});
const FACTS = [fact("mbx-a", A), fact("mbx-b", B)];
const ROWS = [row("mbx-a", A), row("mbx-b", B)];
const CONSENT = {
  seedConfirmedAt: "2026-11-01T00:00:00.000Z",
  dormancyDays: 60,
  blockRemoteImagesAt: null,
  loadTrackingPixelsAt: null,
  onboardingCompletedAt: "2026-11-02T00:00:00.000Z",
  screeningBaselineAt: null,
};
const consent = { state: async () => CONSENT } as unknown as ConsentWire;

function verbs(): FirstRunWire & { organize: ReturnType<typeof vi.fn> } {
  return {
    ai: "unset",
    probe: () => new Promise(() => {}),
    connect: () => new Promise(() => {}),
    organize: vi.fn(async () => "stored"),
    complete: vi.fn(async () => {}),
    setAiEnabled: vi.fn(async () => {}),
    probeReason: () => null,
    probeMessage: () => null,
  } as unknown as FirstRunWire & { organize: ReturnType<typeof vi.fn> };
}

/** What a host alone hands the section here: the second factor's dialog as presses, and no calendar's half. */
const seen = { asks: [] as FactorAsk[], shown: 0 };
/** The dialog's stand-in, counted each time it is put on screen: a second ask is a second mount. */
function counted(): FactorSlot {
  const buttons = factorButtons(seen);
  function Shown({ ask }: { readonly ask: FactorAsk }) {
    useEffect(() => {
      seen.shown += 1;
    }, []);
    return <>{buttons(ask)}</>;
  }
  return (ask) => <Shown ask={ask} />;
}
const PARTS: MailboxesParts = { factor: counted(), calendar: NONE };
/** Made once, as a host makes them: Settings with the Mailboxes section alone, and the mail's stages. */
const SETTINGS = mailSettings({ ...NO_PANE_PARTS, mailboxes: PARTS });
const STAGE_PARTS: MailStageParts = {
  firstRun: { factor: factorButtons(seen), pair: NONE, aiProvider: NONE, calendar: NONE },
};
const STAGES = mailStages(STAGE_PARTS);
/** The section's feature as a host hands it: its notices over the ground's mail state. */
const FEATURE = { name: "mailboxes", render: () => null, notice: mailboxesNotices(useMailState) } as const;

const OHBOX: PlaceEntry = {
  id: "ohbox",
  body: "ohbox",
  rail: null,
  panes: { kind: "columns", List: () => <p>the Ohbox</p>, Reading: "reader" },
};

interface Seated {
  readonly at?: string;
  readonly settings?: PlaceEntry | None;
  readonly mailboxCapability?: FrameHost["capabilities"]["mailboxes"];
  readonly openLink?: (href: string) => void;
  readonly managed?: boolean;
  /** The account's mailboxes as the ground's mail state reads them, by account. */
  readonly facts?: (scope: string) => readonly MailboxFacts[];
  /** The section's own wire, by account. */
  readonly pane: (scope: string) => MailboxesWire | None;
  readonly connect?: ConnectWire | None;
  readonly firstRun?: FirstRunWire;
  /** The host hands the mail's stages: `false`, none. */
  readonly stages?: boolean;
  readonly organizerNotice?: OrganizerNoticeWire;
  readonly gapLetters?: GapLettersWire;
  readonly letters?: readonly EngineMessage[];
  readonly account?: AccountPaneParts;
}

async function seated(o: Seated) {
  const mail = fakeMail(o.letters ?? []);
  const syncOnce = vi.fn(async () => undefined);
  const engine = {
    ...mail.engine,
    syncOnce,
    storeCoverage: () => ({ state: "unknown" }),
  } as unknown as OhmailEngine;
  const address = fakeAddress(o.at ?? "#/settings/mailboxes");
  const settings =
    o.settings ??
    (o.account === undefined
      ? SETTINGS
      : mailSettings({ ...NO_PANE_PARTS, mailboxes: PARTS, account: o.account }));
  const account = o.managed ? "inBrowser" : o.account === undefined ? NONE : "here";
  const reads: string[] = [];
  const hostOf = (scope: string): FrameHost => {
    const made = fakeHost({
      engine,
      service: o.managed ? "managed" : "self",
      scope,
      places: { ohbox: OHBOX, settings },
      ...(o.stages === false ? {} : { stages: STAGES }),
      above: MailGround,
      features: {
        mailboxes: FEATURE,
        ...(account === NONE ? {} : { account: { name: "account", render: () => null } as const }),
      },
      mailboxes: async () => {
        reads.push(scope);
        return [...(o.facts ?? (() => FACTS))(scope)];
      },
      wires: {
        consent,
        mailboxes: o.pane(scope),
        connect: o.connect ?? NONE,
        firstRun: o.firstRun ?? verbs(),
        ...(o.organizerNotice ? { organizerNotice: o.organizerNotice } : {}),
        ...(o.gapLetters ? { gapLetters: o.gapLetters } : {}),
      },
      address,
    });
    return {
      ...made.host,
      ...(o.openLink ? { device: { ...made.host.device, openLink: o.openLink } } : {}),
      capabilities: {
        ...made.host.capabilities,
        mailboxes: o.mailboxCapability ?? "here",
        account,
        firstRunDoor: "cloud",
      },
    };
  };
  const frame = (scope: string) => (
    <TextProvider locale="en" messages={MESSAGES} timeZone="UTC">
      <Frame host={hostOf(scope)} />
    </TextProvider>
  );
  const view = render(frame(SCOPE));
  if (settings !== NONE && address.read().startsWith("#/settings/mailboxes")) {
    await screen.findByRole("navigation", { name: settingsEn.settings.navAria });
    await screen.findByRole("heading", { level: 1, name: settingsEn.settings.mailboxes });
  }
  return { address, reads, syncOnce, as: (scope: string) => view.rerender(frame(scope)) };
}

beforeEach(() => {
  seen.asks.length = 0;
  seen.shown = 0;
  localStorage.clear();
  sessionStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the page's foot has the one way to add a mailbox", () => {
  /** What the page's foot holds, and what its scrolling rows do. */
  const parts = () => {
    const sheet = screen.getByRole("region", { name: settingsEn.settings.title });
    const verbsIn = (box: Element | null) =>
      [...(box?.querySelectorAll("button") ?? [])]
        .map((button) => button.textContent)
        .filter((word) => word === M.connect || word === M.setupAgain);
    return {
      foot: verbsIn(sheet.querySelector(".oh-sheet-foot")),
      rows: verbsIn(sheet.querySelector(".oh-sheet-scroll")),
    };
  };
  const open = async (allowance: NonNullable<Parameters<typeof fakePane>[0]>["allowance"]) => {
    const pane = fakePane({ list: [ok(ROWS)], allowance });
    const seat = await seated({ pane: () => pane.wire, connect: fakeDoor().door });
    await screen.findByRole("button", { name: M.setupAgain });
    await answered();
    return seat;
  };

  it("Add a mailbox and Run setup again, once each, and Add goes to the add run", async () => {
    const { address } = await open([ALLOWED]);
    expect(parts()).toEqual({ foot: [M.connect, M.setupAgain], rows: [] });
    press(M.connect);
    await settle();
    expect(address.read()).toContain("first-run/add");
  });

  it("at the plan's limit the same press says the limit and connects nothing", async () => {
    const { address } = await open([
      ok({ emailVerified: true, access: { canAddMailbox: true, mailboxes: 2 } }),
    ]);
    expect(parts()).toEqual({ foot: [M.connect, M.setupAgain], rows: [] });
    press(M.connect);
    expect(screen.getByRole("dialog", { name: "2 of 2 mailboxes" }).textContent).toContain(M.limitLine);
    expect(address.read()).toContain("#/settings/mailboxes");
  });

  it("offers no Add while an address is unverified or the allowance is unread, and the setup stays", async () => {
    await open([ok({ emailVerified: false, access: null })]);
    expect(parts()).toEqual({ foot: [M.setupAgain], rows: [] });
    expect(section().getByText(M.blocked_email_unverified)).toBeTruthy();
  });
});

describe("the section reads the account's mailboxes over the ground", () => {
  it("keeps the filing summary above the device roster", async () => {
    const pane = fakePane({ list: [ok(ROWS)], allowance: [ALLOWED] });
    const settings = mailSettings({
      ...NO_PANE_PARTS,
      mailboxes: {
        ...PARTS,
        operations: ({ render }) => render({ invalid: [], row: () => ({ onComputer: true }) }, ROWS),
      },
    });
    await seated({
      managed: true,
      settings,
      pane: () => pane.wire,
      facts: () => [
        fact("garden", "garden@post.example", {
          filing: {
            due: 3,
            stuck: 3,
            stuckSince: new Date(Date.now() - 3600000).toISOString(),
            deferred: 0,
            oldestPendingAt: null,
            nextAttemptAt: null,
            attempts: 4,
            lastRefusalClass: null,
            asOf: new Date().toISOString(),
            lastCycleAt: null,
          },
        }),
      ],
    });
    await answered();
    const roster = section().getByRole("button", { name: named(A) });
    const summary = section().getByText(/messages have not been filed/);
    expect(summary.compareDocumentPosition(roster) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("walks from the Settings rail into Mailboxes and Account where the host registers both", async () => {
    const pane = fakePane({ list: [ok(ROWS)], allowance: [ALLOWED] });
    const accountDoor = {
      who: async () => ({ ok: true as const, value: { address: A } }),
      signOut: async () => "left" as const,
      toErase: () => undefined,
      toSignIn: () => undefined,
    };
    const passwordDoor = { change: async () => ({ ok: true as const, value: { ended: 0 } }) };
    const { address } = await seated({
      pane: () => pane.wire,
      account: {
        useDoor: () => accountDoor,
        password: { useDoor: () => passwordDoor, factor: () => null },
      },
    });
    await answered();
    const nav = within(screen.getByRole("navigation", { name: settingsEn.settings.navAria }));
    const mailboxes = nav.getByRole("button", { name: settingsEn.settings.mailboxes });
    const account = nav.getByRole("button", { name: settingsEn.settings.account });
    expect(nav.getAllByRole("button")).toEqual([mailboxes, account]);
    const rail = within(screen.getByRole("navigation", { name: "Places" }));
    rail.getByRole("button", { name: settingsEn.settings.title }).focus();
    const key = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
    key("ArrowRight");
    expect(document.activeElement).toBe(mailboxes);
    key("ArrowRight");
    expect(document.activeElement).toBe(screen.getByRole("region", { name: settingsEn.settings.mailboxes }));
    key("Escape");
    expect(document.activeElement).toBe(mailboxes);

    key("ArrowDown");
    expect(document.activeElement).toBe(account);
    key("Enter");
    expect(address.read()).toBe("#/settings/account");
    const region = await screen.findByRole("region", { name: settingsEn.settings.account });
    key("ArrowRight");
    expect(document.activeElement).toBe(region);
    key("ArrowLeft");
    expect(document.activeElement).toBe(account);
  });

  it("lists the account's own mailboxes from the section's wire, and its count is the mail state's live mailboxes (a disabled one not counted)", async () => {
    const pane = fakePane({ list: [ok(ROWS)], allowance: [ALLOWED] });
    await seated({
      pane: () => pane.wire,
      facts: () => [...FACTS, fact("mbx-old", "old@lichtgrat.example", { status: "disabled" })],
    });
    await answered();
    expect(head()).toEqual({ name: settingsEn.settings.mailboxes, count: "2" });
    expect(rowOf(A)).toBeTruthy();
    expect(rowOf(B)).toBeTruthy();
    expect(pane.of("list").map((c) => c.args[0])).toEqual([{ counts: true }]);
  });

  it("a mailbox read for the first time is not up to date, though a pass has ended", async () => {
    const check = { lastSyncAt: FACTS[0]!.lastSyncAt, initialImportCompletedAt: null };
    const pane = fakePane({ list: [ok([row("mbx-a", A, check)])], allowance: [ALLOWED] });
    await seated({ pane: () => pane.wire, facts: () => [fact("mbx-a", A, check)] });
    await answered();
    fireEvent.click(rowOf(A));
    await answered();
    expect(screen.queryByText(M.upToDate)).toBeNull();
    expect(screen.getAllByText(words(M.syncRunning)).length).toBeGreaterThan(0);
  });

  it("shows a Cloud mailbox as connected while its desktop copy is still catching up", async () => {
    const check = {
      lastSyncAt: null,
      initialImportCompletedAt: null,
      hostedLastSyncAt: FACTS[0]!.lastSyncAt,
    };
    const pane = fakePane({ list: [ok([row("mbx-a", A, check)])], allowance: [ALLOWED] });
    await seated({
      managed: true,
      pane: () => pane.wire,
      facts: () => [fact("mbx-a", A, { status: "connected", ...check })],
    });
    await answered();
    const nav = within(screen.getByRole("navigation", { name: settingsEn.settings.navAria }));
    expect(nav.getByText(menuEn.settingsMenu.mailboxConnected)).toBeTruthy();
    fireEvent.click(nav.getByRole("button", { name: settingsEn.settings.mailboxes }));
    await answered();
    const mailbox = rowOf(A);
    expect(within(mailbox).getByText(words(`${M.status_connected} ·`))).toBeTruthy();
    expect(within(mailbox).getByText(words(M.syncedAgo.split("{")[0]!))).toBeTruthy();
    expect(within(mailbox).queryByText(words(M.syncFirstPending.split("{")[0]!))).toBeNull();
    fireEvent.click(mailbox);
    expect(document.querySelector(".mbx-status")?.textContent).toMatch(/\d/);
  });

  it("draws nothing where the host answers the section's wire with none, and asks nothing of any wire", async () => {
    const door = fakeDoor();
    const firstRun = verbs();
    await seated({ pane: () => NONE, connect: door.door, firstRun });
    await answered();
    expect(head().name).toBe(settingsEn.settings.mailboxes);
    expect(screen.queryByText(M.modeSelfhost)).toBeNull();
    expect(screen.queryByRole("button", { name: M.connect })).toBeNull();
    expect(door.calls).toEqual([]);
    expect(firstRun.organize).not.toHaveBeenCalled();
  });

  it("a write the server took asks the engine to sync once and reads the mail state again; Sync now asks the server and reads the mail state again", async () => {
    const door = fakeDoor({ edit: [ok(null)] });
    const pane = fakePane({
      list: [ok(ROWS), ok(ROWS), ok(ROWS)],
      allowance: [ALLOWED, ALLOWED, ALLOWED],
      resync: [ok(null)],
    });
    const made = await seated({
      at: "#/settings/mailboxes?mailbox=mbx-a",
      pane: () => pane.wire,
      connect: door.door,
    });
    await answered();
    const at = () => ({ reads: made.reads.length, engine: made.syncOnce.mock.calls.length });
    const rest = at();
    press(M.syncNow);
    await answered();
    expect(pane.of("resync").map((c) => c.args)).toEqual([["mbx-a"]]);
    const synced = at();
    expect({ engine: synced.engine - rest.engine, readAgain: synced.reads > rest.reads }).toEqual({
      engine: 0,
      readAgain: true,
    });

    press(M.edit);
    fireEvent.change(screen.getByLabelText(M.passwordLabel), { target: { value: "a new one" } });
    press(M.continue);
    await answered();
    expect(door.of("edit")).toHaveLength(1);
    const saved = at();
    expect({ engine: saved.engine - synced.engine, readAgain: saved.reads > synced.reads }).toEqual({
      engine: 1,
      readAgain: true,
    });
  });
});

describe("connecting goes to the first run's add run over the ground", () => {
  it("Connect a mailbox writes the add run into the address and the first run's mailbox step stands; with no first run it is not offered", async () => {
    const pane = fakePane({ list: [ok(ROWS)], allowance: [ALLOWED] });
    const made = await seated({ pane: () => pane.wire, connect: fakeDoor().door });
    await answered();
    press(M.connect);
    await answered();
    expect(made.address.read()).toBe("#/first-run/add");
    expect(await screen.findByLabelText(O.address)).toBeTruthy();
    expect(pane.writes()).toEqual([]);

    cleanup();
    const none = fakePane({ list: [ok(ROWS)], allowance: [ALLOWED] });
    await seated({ pane: () => none.wire, connect: fakeDoor().door, stages: false });
    await answered();
    expect(rowOf(A)).toBeTruthy();
    expect(screen.queryByRole("button", { name: M.connect })).toBeNull();
  });

  it("the address's word opens a row only where the account's own rows hold it; a word no row holds opens nothing and sends nothing", async () => {
    const pane = fakePane({ list: [ok(ROWS)], allowance: [ALLOWED] });
    await seated({ at: "#/settings/mailboxes?mailbox=mbx-b", pane: () => pane.wire });
    await answered();
    expect([rowOf(A).getAttribute("aria-expanded"), rowOf(B).getAttribute("aria-expanded")]).toEqual([
      "false",
      "true",
    ]);

    cleanup();
    const one = fakePane({ list: [ok([row("mbx-a", A)])], allowance: [ALLOWED] });
    await seated({
      at: "#/settings/mailboxes?mailbox=mbx-elsewhere",
      pane: () => one.wire,
      facts: () => [FACTS[0]!],
    });
    await answered();
    expect(rowOf(A).getAttribute("aria-expanded")).toBe("false");
    expect(one.calls.map((c) => c.verb).sort()).toEqual(["allowance", "list"]);
  });
});

/* THE SINKS a password must never reach, as `secret-in-its-mounts.test.tsx` walks them: every store, the address, the
   console and any request beside the two wires. */
let written: string[] = [];
let reached: string[] = [];
const record =
  (sink: string) =>
  (...args: unknown[]): void => {
    written.push(
      `${sink}: ${args.map((arg) => (typeof arg === "string" ? arg : (JSON.stringify(arg) ?? String(arg)))).join(" ")}`,
    );
  };
const never =
  (name: string) =>
  (..._args: unknown[]): never => {
    reached.push(name);
    throw new Error(`${name} was reached`);
  };
function onThePage(): { markup: boolean; fields: string[] } {
  const fields = [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")]
    .filter((field) => field.value.includes("MARKER"))
    .map((field) => field.getAttribute("type") ?? "text");
  return { markup: document.documentElement.outerHTML.includes("MARKER"), fields };
}
const besidesPass = (call: Call): string =>
  JSON.stringify(call.sent, (key, value: unknown) => (key === "pass" ? undefined : value)) ?? "";
function clean(calls: readonly Call[], mounts: unknown): void {
  expect(written.filter((line) => line.includes("MARKER"))).toEqual([]);
  expect(reached).toEqual([]);
  for (const call of calls) {
    expect(besidesPass(call)).not.toContain("MARKER");
    expect(call.sealed).not.toContain("MARKER");
  }
  expect(JSON.stringify(mounts) ?? "").not.toContain("MARKER");
}

describe("an edit of a mailbox whose domain is internationalized", () => {
  it("is titled with the mailbox's address in Unicode, never in its ASCII form", async () => {
    const ascii = "post@xn--bcher-kva.example";
    const pane = fakePane({ list: [ok([row("mbx-a", ascii)])], allowance: [ALLOWED] });
    await seated({
      at: "#/settings/mailboxes?mailbox=mbx-a",
      pane: () => pane.wire,
      connect: fakeDoor().door,
      facts: () => [fact("mbx-a", ascii)],
    });
    await answered();
    press(M.edit);
    expect(section().getByText(M.editTitle.replace("{address}", "post@bücher.example"))).toBeTruthy();
    expect(section().queryByText(/xn--/)).toBeNull();
  });
});

describe("an edit's password, over the ground", () => {
  beforeEach(() => {
    written = [];
    reached = [];
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(record("storage"));
    vi.spyOn(window.history, "pushState").mockImplementation(record("history"));
    vi.spyOn(window.history, "replaceState").mockImplementation(record("history"));
    for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const)
      vi.spyOn(console, method).mockImplementation(record(`console.${method}`));
    vi.stubGlobal("fetch", vi.fn(never("fetch")));
    vi.stubGlobal("XMLHttpRequest", vi.fn(never("XMLHttpRequest")));
    vi.stubGlobal("WebSocket", vi.fn(never("WebSocket")));
    vi.stubGlobal("Image", vi.fn(never("Image")));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is in its one field and in the patch's `pass` for the opened mailbox's id alone, through a refusal and the save; never in the section's wire, the address, a store or the markup", async () => {
    const door = fakeDoor({ edit: [REFUSED_PASSWORD, ok(null)] });
    const pane = fakePane({
      list: [ok(ROWS), ok(ROWS), ok(ROWS)],
      allowance: [ALLOWED, ALLOWED, ALLOWED, ALLOWED],
    });
    const made = await seated({
      at: "#/settings/mailboxes?mailbox=mbx-b",
      pane: () => pane.wire,
      connect: door.door,
    });
    await answered();
    press(M.edit);
    fireEvent.change(screen.getByLabelText(M.passwordLabel), { target: { value: MARKER } });
    expect(onThePage()).toEqual({ markup: false, fields: ["password"] });

    press(M.continue);
    await answered();
    /* Refused: the stored login stands, and what was typed stays in its field alone. */
    expect(onThePage()).toEqual({ markup: false, fields: ["password"] });
    clean(door.calls, [pane.calls, made.address.writes, made.address.read()]);

    press(M.continue);
    await answered();
    const edits = door
      .of("edit")
      .map((c) => c.sent as { mailboxId: string; patch: { imap: { pass: string } } });
    expect(edits.map((e) => e.mailboxId)).toEqual(["mbx-b", "mbx-b"]);
    expect(edits[1]!.patch.imap.pass).toBe(MARKER);
    /* Saved: the form left its row, and the password went with its field. */
    expect(onThePage()).toEqual({ markup: false, fields: [] });
    clean(door.calls, [pane.calls, made.address.writes, made.address.read()]);
  });
});

describe("a mailbox whose password is refused, over the ground", () => {
  it("is said once on its page, and Sign in again opens the row's own form", async () => {
    const refused = { errorCode: "auth", status: "error" } as const;
    const pane = fakePane({ list: [ok([row("mbx-a", A, refused), row("mbx-b", B)])], allowance: [ALLOWED] });
    await seated({
      pane: () => pane.wire,
      connect: fakeDoor({}).door,
      facts: () => [fact("mbx-a", A, refused), fact("mbx-b", B)],
    });
    await answered();
    expect(screen.queryByRole("button", { name: frameEn.frame.connection.act.mailboxes })).toBeNull();
    press(mailboxesEn.mailboxes.signInAgainAction);
    await answered();
    expect(rowOf(A).getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector('input[type="password"]')).not.toBeNull();
  });

  const refused = { errorCode: "auth", status: "error" } as const;
  const listed = () => ({
    pane: fakePane({ list: [ok([row("mbx-a", A), row("mbx-b", B, refused)])], allowance: [ALLOWED] }),
    facts: () => [fact("mbx-a", A), fact("mbx-b", B, refused)],
  });
  const signInAgain = mailboxesEn.mailboxes.signInAgainAction;

  it.each([
    ["resyncAndOut", true, mailboxesEn.mailboxes.signInAtWeb],
    ["resyncOnly", true, mailboxesEn.mailboxes.signInAtWeb],
    ["resyncAndOut", false, mailboxesEn.mailboxes.signInAtServer],
    ["resyncOnly", false, mailboxesEn.mailboxes.signInAtServer],
  ] as const)(
    "a copy (%s, managed: %s) offers Details, and the row says where to sign in again and leads there",
    async (capability, managed, where) => {
      const { pane, facts } = listed();
      const out = vi.fn();
      const left = vi.fn();
      await seated({
        pane: () => ({ ...pane.wire, out }),
        facts,
        managed,
        mailboxCapability: capability,
        openLink: left,
      });
      await answered();
      expect(screen.queryByRole("button", { name: signInAgain })).toBeNull();
      press(mailboxesEn.mailboxes.details);
      await answered();
      expect(rowOf(B).getAttribute("aria-expanded")).toBe("true");
      const lines = within(section().getByRole("group", { name: B }));
      expect(lines.getByText(where)).toBeTruthy();
      const web = lines.queryByRole("link", { name: signInAgain });
      const setup = lines.queryByRole("button", { name: mailboxesEn.mailboxes.desktopOpenSetup });
      // A managed copy links this very mailbox's form on the web; a server's own copy the page its host knows.
      expect([web?.getAttribute("href"), web?.getAttribute("target")]).toEqual(
        managed
          ? ["https://ohmail.app/login#/settings/mailboxes?mailbox=mbx-b", "_blank"]
          : [undefined, undefined],
      );
      if (setup) fireEvent.click(setup);
      expect(left).not.toHaveBeenCalled();
      expect(out).toHaveBeenCalledTimes(!managed && capability === "resyncAndOut" ? 1 : 0);
    },
  );

  it("a host with a sign-in form of its own opens that form for the refused mailbox", async () => {
    const { pane, facts } = listed();
    const opened = vi.fn();
    const operations: MailboxesParts["operations"] = ({ render: draw }) =>
      draw({ invalid: [], row: (m) => ({ onComputer: true, signIn: () => opened(m.address) }) }, [
        row("mbx-a", A),
        row("mbx-b", B, refused),
      ] as never);
    const settings = mailSettings({ ...NO_PANE_PARTS, mailboxes: { ...PARTS, operations } });
    await seated({ pane: () => pane.wire, facts, settings });
    await answered();
    press(signInAgain);
    await answered();
    expect(opened.mock.calls).toEqual([[B]]);
    expect(rowOf(B).getAttribute("aria-expanded")).toBe("true");
  });

  it("a host that offers the provider's sign-in but no editing of a password says Details, for the row holds no field", async () => {
    const { pane, facts } = listed();
    await seated({ pane: () => pane.wire, connect: { ...fakeDoor({}).door, edit: NONE }, facts });
    await answered();
    expect(screen.queryByRole("button", { name: signInAgain })).toBeNull();
    press(mailboxesEn.mailboxes.details);
    await answered();
    expect(rowOf(B).getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector('input[type="password"]')).toBeNull();
  });

  it("the notice yields only while the row it is about stands open: closed again, the refused password is said once more", async () => {
    const pane = fakePane({ list: [ok([row("mbx-a", A, refused), row("mbx-b", B)])], allowance: [ALLOWED] });
    await seated({
      pane: () => pane.wire,
      connect: fakeDoor({}).door,
      facts: () => [fact("mbx-a", A, refused), fact("mbx-b", B)],
    });
    await answered();
    press(signInAgain);
    await answered();
    expect(rowOf(A).getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByRole("button", { name: signInAgain })).toBeNull();
    fireEvent.click(rowOf(A));
    await answered();
    expect(rowOf(A).getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("button", { name: signInAgain })).toBeTruthy();
  });
});

describe("a removal, over the ground", () => {
  const erased = ok({ erasing: false, mailboxId: id("mbx-b"), messages: 3, drafts: 1, draftsUnanchored: 0 });

  it("nothing is sent until the address is typed and the erasure chosen; then one erasure for the row it was opened on, as typed", async () => {
    const pane = fakePane({
      list: [ok(ROWS), ok([ROWS[0]!])],
      allowance: [ALLOWED, ALLOWED],
      erase: [erased],
    });
    await seated({ at: "#/settings/mailboxes?mailbox=mbx-b", pane: () => pane.wire });
    await answered();
    press(M.remove);
    await settle();
    expect(pane.writes()).toEqual([]);
    fireEvent.click(screen.getByRole("radio", { name: M.removeEraseChoice }));
    /* Chosen, with nothing typed: the press sends nothing. */
    press(M.removeEraseConfirm);
    await settle();
    expect(pane.writes()).toEqual([]);
    fireEvent.change(screen.getByLabelText(M.removeEraseTypeLabel), { target: { value: B } });
    press(M.removeEraseConfirm);
    await answered();
    expect(pane.writes().map((c) => [c.verb, ...c.args])).toEqual([["erase", "mbx-b", B]]);
  });

  it("keeping the copy removes the row it was opened on, once; closed, nothing is sent", async () => {
    const pane = fakePane({
      list: [ok(ROWS), ok([ROWS[1]!])],
      allowance: [ALLOWED, ALLOWED],
      remove: [ok(null)],
    });
    await seated({ at: "#/settings/mailboxes?mailbox=mbx-a", pane: () => pane.wire });
    await answered();
    press(M.remove);
    await settle();
    press(M.removeCancel);
    await settle();
    expect(pane.writes()).toEqual([]);

    press(M.remove);
    await settle();
    fireEvent.click(screen.getByRole("radio", { name: M.removeKeepChoice }));
    press(M.removeConfirm);
    await answered();
    expect(pane.writes().map((c) => [c.verb, ...c.args])).toEqual([["remove", "mbx-a"]]);
  });

  it("its confirmation is the kit's dialog over the window, named by its question: the keys stand on Keep it, a refusal is said in it, and Escape keeps the mailbox", async () => {
    const busy = {
      ok: false as const,
      refusal: refusal("mailbox_busy", {}, 409, "The mailbox is busy for a moment."),
    };
    const pane = fakePane({ list: [ok(ROWS)], allowance: [ALLOWED, ALLOWED], remove: [busy] });
    await seated({ at: "#/settings/mailboxes?mailbox=mbx-b", pane: () => pane.wire });
    await answered();
    press(M.remove);
    await settle();
    const asked = M.removeTitle.replace("{address}", B);
    const question = screen.getByRole("dialog", { name: asked });
    expect(document.activeElement).toBe(within(question).getByRole("button", { name: M.removeCancel }));
    fireEvent.click(within(question).getByRole("button", { name: M.removeConfirm }));
    await answered();
    expect(
      within(screen.getByRole("dialog", { name: asked })).getByText("The mailbox is busy for a moment."),
    ).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await settle();
    expect(screen.queryByRole("dialog", { name: asked })).toBeNull();
    expect(pane.writes().map((c) => [c.verb, ...c.args])).toEqual([["remove", "mbx-b"]]);
  });
});

describe("organizing a mailbox another install holds, over the ground", () => {
  /** Held by an install of the person's own elsewhere: this one reads it. */
  const held = row("mbx-b", B, {
    organizerRole: "reader",
    organizedBy: { kind: "local", name: "Mila's MacBook", since: "2026-11-10T08:00:00.000Z" },
  });
  const peek = ok({
    state: "held" as const,
    holders: [
      {
        kind: "local",
        displayName: "Mila's MacBook",
        heartbeatAt: "2026-11-16T08:55:00.000Z",
        active: true,
      },
    ] as never[],
    unreadable: 0,
  });
  const taken = ok({ outcome: "authorized" as const });

  it("is asked first, and one take-over is sent after its own press, with the intent the press chose", async () => {
    const pane = fakePane({
      list: [ok([ROWS[0]!, held]), ok([ROWS[0]!, held])],
      allowance: [ALLOWED, ALLOWED],
      organizer: [peek],
      organizeHere: [taken],
    });
    await seated({ at: "#/settings/mailboxes?mailbox=mbx-b", pane: () => pane.wire });
    await answered();
    press(M.organizerCheckServer);
    await answered();
    expect(pane.of("organizer").map((c) => c.args)).toEqual([["mbx-b"]]);
    expect(pane.of("organizeHere")).toEqual([]);
    press(M.organizerConfirm);
    await answered();
    expect(pane.of("organizeHere").map((c) => c.args)).toEqual([["mbx-b", {}]]);
  });

  it("under a second-factor refusal the same press is sent once more after the factor; Cancel sends nothing", async () => {
    const pane = fakePane({
      list: [ok([ROWS[0]!, held]), ok([ROWS[0]!, held])],
      allowance: [ALLOWED, ALLOWED],
      organizer: [peek, peek],
      organizeHere: [WINDOW_CLOSED, taken, WINDOW_CLOSED],
    });
    await seated({ at: "#/settings/mailboxes?mailbox=mbx-b", pane: () => pane.wire });
    await answered();
    press(M.organizerCheckServer);
    await answered();
    press(M.organizerConfirm);
    await answered();
    expect(seen.shown).toBe(1);
    expect(
      within(screen.getByRole("dialog", { name: "the second factor" })).getByText(M.factorBodyTakeover),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "verify" }));
    await answered();
    expect(pane.of("organizeHere").map((c) => c.args)).toEqual([
      ["mbx-b", {}],
      ["mbx-b", {}],
    ]);

    /* Asked again later, Cancel: nothing more is sent. */
    press(M.organizerCheckServer);
    await answered();
    press(M.organizerConfirm);
    await answered();
    fireEvent.click(screen.getByRole("button", { name: "cancel" }));
    await answered();
    expect(pane.of("organizeHere")).toHaveLength(3);
    expect(screen.queryByRole("dialog", { name: "the second factor" })).toBeNull();
  });

  it("what a press would send changed while the take-over was on its way: a second-factor refusal then parks nothing", async () => {
    const answer = later<Answered<OrganizeAnswer>>();
    const pane = fakePane({
      list: [ok([ROWS[0]!, held]), ok([ROWS[0]!, held])],
      allowance: [ALLOWED, ALLOWED],
      organizer: [peek],
      organizeHere: [answer.promise],
    });
    await seated({ at: "#/settings/mailboxes?mailbox=mbx-b", pane: () => pane.wire });
    await answered();
    press(M.organizerCheckServer);
    await answered();
    press(M.organizerConfirm);
    await settle();
    /* The person opens the removal of the same mailbox: the take-over on its way is moved under. */
    press(M.remove);
    await act(async () => answer.resolve(WINDOW_CLOSED));
    await answered();
    expect({ asked: seen.shown, sent: pane.of("organizeHere").length }).toEqual({ asked: 0, sent: 1 });
    expect(screen.getByText(M.cancelledNothingChanged)).toBeTruthy();
  });
});

describe("another account under the same frame", () => {
  const C = "post@hohtenn.example";
  /** The first account with its two rows, the second with one of its own; each account's own wire. */
  async function twoAccounts(script: Parameters<typeof fakePane>[0], connect: ConnectWire | None = NONE) {
    const first = fakePane({ list: [ok(ROWS), ok(ROWS)], allowance: [ALLOWED, ALLOWED], ...script });
    const second = fakePane({ list: [ok([row("mbx-c", C)])], allowance: [ALLOWED] });
    const made = await seated({
      at: "#/settings/mailboxes?mailbox=mbx-a",
      pane: (scope) => (scope === SCOPE ? first.wire : second.wire),
      connect,
      facts: (scope) => (scope === SCOPE ? FACTS : [fact("mbx-c", C)]),
    });
    return { first, second, made };
  }

  it("the list is read again for it; the first account's opened row and an edit's typed words are gone, and none of it was stored", async () => {
    const stored = vi.spyOn(Storage.prototype, "setItem");
    const door = fakeDoor();
    const { second, made } = await twoAccounts({}, door.door);
    await answered();
    press(M.edit);
    fireEvent.change(screen.getByLabelText(M.passwordLabel), { target: { value: MARKER } });
    expect(onThePage().fields).toEqual(["password"]);

    made.as("acct-2");
    await answered();
    expect(second.of("list")).toHaveLength(1);
    expect(rowOf(C).getAttribute("aria-expanded")).toBe("false");
    expect(section().queryByRole("button", { name: named(A) })).toBeNull();
    expect(onThePage()).toEqual({ markup: false, fields: [] });
    expect(stored.mock.calls.filter((call) => JSON.stringify(call).includes("MARKER"))).toEqual([]);
    expect(door.of("edit")).toEqual([]);
  });

  it("a press of the first account parked for its factor is gone with it: a factor verified after the change sends nothing", async () => {
    const { first, made } = await twoAccounts({ remove: [WINDOW_CLOSED, ok(null)] });
    await answered();
    press(M.remove);
    await settle();
    press(M.removeConfirm);
    await answered();
    expect(seen.shown).toBe(1);
    const parked = seen.asks.at(-1)!;

    made.as("acct-2");
    await answered();
    expect(screen.queryByRole("dialog", { name: "the second factor" })).toBeNull();
    act(() => parked.onVerified());
    await answered();
    expect(first.of("remove")).toHaveLength(1);
  });
});

describe("the section's notices, in the frame's slot", () => {
  const AT = "2026-11-16T08:00:00.000Z";
  /* As the notices' own case has it: its holder, an install of the person's own, stopped. */
  const stopped = fact("mbx-b", B, {
    organizerRole: "reader",
    organizedBy: { kind: "local", name: "Mila's MacBook", since: AT },
    organizeConsentedAt: null,
    organizerState: "stopped",
    organizerEventAt: AT,
    organizerEventSeenAt: null,
  } as Partial<MailboxFacts>);

  it("that a mailbox stopped being organized is said once with its act, and gone once answered through its wire", async () => {
    const acknowledged: string[] = [];
    const facts = { now: [FACTS[0]!, stopped] };
    const made = await seated({
      at: "#/ohbox",
      pane: () => fakePane().wire,
      facts: () => facts.now,
      organizerNotice: async (mailboxId) => {
        acknowledged.push(mailboxId);
        facts.now = [FACTS[0]!, { ...stopped, organizerEventSeenAt: AT } as MailboxFacts];
      },
    });
    await answered();
    expect(screen.getAllByRole("button", { name: M.noticeDismiss })).toHaveLength(1);
    expect(screen.getAllByText(new RegExp(`stopped organizing ${B.replace(".", "\\.")}`))).toHaveLength(1);
    press(M.noticeDismiss);
    await answered();
    expect(acknowledged).toEqual(["mbx-b"]);
    expect(screen.queryByRole("button", { name: M.noticeDismiss })).toBeNull();
    expect(made.address.read()).toBe("#/ohbox");
  });

  it.each([
    { state: "stopped", holder: "Office · stopped", unknown: "stopped", total: 4 },
    {
      state: "held",
      holder: "Office",
      unknown: "another ohmail",
      total: 5,
    },
  ] as const)(
    "shows the count when the organizer is $state and opens the full roster",
    async ({ state, holder, unknown, total }) => {
      const addresses = [A, B, ...[3, 4, 5].map((n) => A.replace(/^[^@]+/, `mailbox${n}`))].slice(0, total);
      const idOf = (index: number) => `mailbox-${index}`;
      const facts = addresses.map((address, index) =>
        fact(idOf(index), address, {
          organizerRole: "reader",
          organizedBy: { kind: "local", name: index === 1 ? null : "Office", since: AT },
          organizerState: state,
          organizerEventAt: AT,
          organizerEventSeenAt: null,
        } as Partial<MailboxFacts>),
      );
      const pane = fakePane({ list: [ok(addresses.map((address, index) => row(idOf(index), address)))] });
      const acknowledge = vi.fn(async () => {
        throw new TypeError();
      });
      const made = await seated({
        at: "#/ohbox",
        pane: () => pane.wire,
        facts: () => facts,
        organizerNotice: acknowledge,
      });
      await answered();

      const notice = screen.getByRole("button", { name: M.noticeDismiss }).closest('[role="status"]')!;
      expect(notice.textContent).toContain(
        state === "stopped"
          ? `${total} mailboxes are no longer being organized`
          : `${total} mailboxes are organized elsewhere now`,
      );
      for (const address of addresses) expect(notice.textContent).not.toContain(address);

      press(M.noticeDismiss);
      await answered();
      expect(notice.textContent).toContain(M.noticeDismissOffline);

      fireEvent.click(within(notice as HTMLElement).getByRole("button", { name: M.noticeCountShow }));
      const roster = screen.getByRole("dialog");
      expect(
        within(roster)
          .getAllByRole("listitem")
          .map((item) => item.textContent),
      ).toEqual(addresses.map((address, index) => `${address} · ${index === 1 ? unknown : holder}`));
      expect(roster.textContent).toContain(M.noticeDismissOffline);
      fireEvent.click(within(roster).getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(made.address.read()).toBe("#/ohbox");
      expect(acknowledge).toHaveBeenCalledTimes(addresses.length);
    },
  );

  it.each([
    { door: "standalone", capability: "here", settings: NONE, wire: NONE },
    {
      door: "managed",
      capability: "resyncAndOut",
      settings: mailSettings({
        ...NO_PANE_PARTS,
        account: { useBrowserDoor: () => ({ open: async () => true }) },
      }),
      wire: NONE,
    },
    { door: "paired", capability: "resyncOnly", settings: NONE, wire: NONE },
    { door: "without the list wire", capability: "here", settings: SETTINGS, wire: NONE },
    { door: "without mailbox capability", capability: NONE, settings: SETTINGS, wire: fakePane().wire },
  ] as const)(
    "keeps a group pending until inspected on a host that is $door",
    async ({ door, capability, settings, wire }) => {
      const rows = [A, B, ...[3, 4].map((n) => A.replace(/^[^@]+/, `mailbox${n}`))].map((address, index) =>
        fact(`mailbox-${index}`, address, {
          organizerRole: "reader",
          organizedBy: { kind: "local", name: "Office", since: AT },
          organizerState: "held",
          organizerEventAt: AT,
        } as Partial<MailboxFacts>),
      );
      const acknowledge = vi.fn(async () => {});
      await seated({
        at: "#/ohbox",
        pane: () => wire,
        settings,
        mailboxCapability: capability,
        managed: door === "managed",
        facts: () => rows,
        organizerNotice: acknowledge,
      });
      await answered();

      const notice = screen
        .getByText(/4 mailboxes are organized elsewhere/)
        .closest('[role="status"]') as HTMLElement;
      for (const row of rows) expect(notice.textContent).not.toContain(row.address);
      expect(within(notice).queryByRole("button", { name: M.noticeOpenMailboxes })).toBeNull();
      expect(within(notice).queryByRole("button", { name: M.noticeDismiss })).toBeNull();
      expect(acknowledge).not.toHaveBeenCalled();
      fireEvent.click(within(notice).getByRole("button", { name: M.noticeCountShow }));
      const roster = screen.getByRole("dialog");
      expect(
        within(roster)
          .getAllByRole("listitem")
          .map((item) => item.textContent),
      ).toEqual(rows.map((row) => `${row.address} · Office`));
      expect(within(roster).getByRole("button", { name: M.noticeDismiss })).toBeTruthy();
      expect(acknowledge).not.toHaveBeenCalled();
    },
  );

  it("still dismisses a stopped mailbox named in full on a host without the list", async () => {
    const acknowledge = vi.fn(async () => {});
    await seated({
      at: "#/ohbox",
      pane: () => NONE,
      settings: NONE,
      facts: () => [stopped],
      organizerNotice: acknowledge,
    });
    await answered();
    const notice = screen
      .getByRole("button", { name: M.noticeDismiss })
      .closest('[role="status"]') as HTMLElement;
    expect(within(notice).queryByRole("button", { name: M.noticeOpenMailboxes })).toBeNull();
    press(M.noticeDismiss);
    await answered();
    expect(acknowledge).toHaveBeenCalledTimes(1);
    expect(acknowledge).toHaveBeenCalledWith("mbx-b");
    expect(screen.queryByRole("button", { name: M.noticeDismiss })).toBeNull();
  });

  it("the offer about the letters a gap left answers through its wire once", async () => {
    const offered: unknown[] = [];
    const gap = fact("mbx-a", A, { gapLetters: 3, gapStrangers: 0 } as Partial<MailboxFacts>);
    await seated({
      at: "#/ohbox",
      pane: () => fakePane().wire,
      facts: () => [gap],
      gapLetters: async (mailboxId, answer) => void offered.push([mailboxId, answer]),
    });
    await answered();
    press(words("File them"));
    await answered();
    expect(offered).toEqual([["mbx-a", { file: true, count: 3, strangers: 0 }]]);
  });
});

describe("a provider's sign-in that came back", () => {
  it("is said once at the section, as the server's sentence in an alert; one watch for a mount, and the first account's watch stops when another account stands", async () => {
    const door = fakeDoor({
      ways: { microsoft: { redirect: true, device: false } },
      returned: { kind: "failed", reason: null, message: "The provider did not answer in time." },
    });
    const made = await seated({
      pane: () => fakePane({ list: [ok(ROWS), ok(ROWS)], allowance: [ALLOWED, ALLOWED] }).wire,
      connect: door.door,
    });
    await answered();
    const said = screen.getAllByText("The provider did not answer in time.");
    expect(said).toHaveLength(1);
    expect(said[0]!.closest('[role="alert"]')).not.toBeNull();
    expect(door.returned.listeners()).toBe(1);

    made.as("acct-2");
    await answered();
    expect(door.returned.listeners()).toBe(1);
  });
});
