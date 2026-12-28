/** @vitest-environment jsdom */
/**
 * THE RAIL'S FOOT, FED BY THE MAIL GROUND (`MailRail`), and the rail's way to write.
 *
 * The account's line names the person (a mailbox's own name, its address only where it has none) with the count of
 * the account's mailboxes under it, and leads to Settings' Mailboxes; it is withheld where the host hands no Settings.
 * Pull new mail is one press with one flight: a second press while one is out rings nothing. The way to write prints
 * its key while the mail's own `c` is bound, which is where the host hands the place that writes.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "../../../testing/src/keyboard.js";
import { EngineContext } from "@ohmail/app-logic/engine";
import { SYNC_SETTLED, SYNC_FAILURE_STREAK, type SyncStatus } from "@ohmail/app-logic/session/sync-scheduler";
import { SyncActivity } from "../../src/frame/SyncActivity.js";
import { SearchIndexProgress } from "../../src/frame/sync-activity.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OhmailEngine } from "@ohmail/client-engine";
import type { MailboxFacts } from "@ohmail/app-logic/mail-state/mail-state";
import type { FrameHost, FramePlaces, PlaceEntry } from "../../src/frame/contract.js";
import { CompanionSwitchContext } from "../../src/frame/ProductSwitch.js";
import { Frame } from "../../src/frame/Frame.js";
import { NONE, type ConsentWire, type HostReads, type MailboxesWire } from "../../src/host/index.js";
import { MailGround, mailSettings, NO_PANE_PARTS } from "../../src/mail/index.js";
import { ListMenu } from "../../src/place-list/ListMenu.js";
import { TextProvider } from "../../src/text/index.js";
import { fakeMail, WORDS } from "../reader/support/mail.js";
import { fakeHost } from "../support/fake-host.js";
import { fakeAddress, fakeWindow, type FakeAddress } from "../support/fake-window.js";
import writeDe from "../../messages/write.de.json" with { type: "json" };
import writeEn from "../../messages/write.en.json" with { type: "json" };
import frameDe from "../../messages/frame.de.json" with { type: "json" };
import settingsDe from "../../messages/settings.de.json" with { type: "json" };
import mailboxDe from "../../messages/mailboxes.de.json" with { type: "json" };
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import settingsEn from "../../messages/settings.en.json" with { type: "json" };
import mailboxEn from "../../messages/mailboxes.en.json" with { type: "json" };

const MESSAGES = { ...WORDS.en, ...frameEn, ...writeEn, ...settingsEn, ...mailboxEn } as never;

const stub = (id: PlaceEntry["id"], says: string): PlaceEntry => ({
  id,
  body: id,
  rail: null,
  panes: { kind: "wide", Wide: () => <p>{says}</p> },
});

/** One mailbox as the account's mail state reads it, with the name its owner gave it where a case names one. */
const mailbox = (raw: string, displayName: string | null, day = 1): MailboxFacts => ({
  id: raw,
  address: `${raw}@lichtgrat.example`,
  displayName,
  status: "active",
  errorCode: null,
  disabledReason: null,
  syncBlockedReason: null,
  syncBlockedSince: null,
  lastSyncAt: null,
  createdAt: new Date(Date.UTC(2026, 10, day)).toISOString(),
  organizerRole: "organizer",
  organizedBy: null,
  organizerChecked: true,
  organizeConsentedAt: "2026-11-02T00:00:00.000Z",
  initialImportCompletedAt: "2026-11-02T00:00:00.000Z",
});
const consentOf = (row: object): ConsentWire => ({ state: async () => row }) as unknown as ConsentWire;
const CONSENT = {
  seedConfirmedAt: "2026-11-01T00:00:00.000Z",
  onboardingCompletedAt: "2026-11-01T00:00:00.000Z",
};

/** The ground's reads answer over a few turns. */
const answered = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await act(async () => {});
};

/** The engine's ring: counted, and held open until the case lets it answer. */
function ringOf() {
  let answer: () => void = () => undefined;
  const requestPull = vi.fn(
    () =>
      new Promise<null>((resolve) => {
        answer = () => resolve(null);
      }),
  );
  return { requestPull, answer: () => answer() };
}

function mount(o: {
  locale?: "en" | "de";
  mailboxes: HostReads["mailboxes"];
  places?: Partial<FramePlaces>;
  ring?: ReturnType<typeof ringOf>;
  readIndex?: () => Promise<number | null>;
  sync?: SyncStatus;
  /** What the case's host answers beside the fake's own answers. */
  answers?: (host: FrameHost) => FrameHost;
}): { address: FakeAddress } {
  const mail = fakeMail([]);
  const engine = {
    ...mail.engine,
    storeCoverage: () => ({ state: "unknown" }),
    pullAvailable: () => o.ring !== undefined,
    requestPull: o.ring?.requestPull ?? (async () => null),
    syncOnce: async () => undefined,
  } as unknown as OhmailEngine;
  const address = fakeAddress("#/ohbox");
  const { host } = fakeHost({
    engine,
    service: "self",
    scope: "acct-1",
    places: o.places ?? { ohbox: stub("ohbox", "the Ohbox"), settings: stub("settings", "Settings") },
    above: MailGround,
    mailboxes: o.mailboxes,
    wires: { consent: consentOf(CONSENT) },
    address,
  });
  const messages =
    o.locale === "de"
      ? ({ ...WORDS.de, ...frameDe, ...writeDe, ...settingsDe, ...mailboxDe } as never)
      : MESSAGES;
  render(
    <TextProvider locale={o.locale ?? "en"} messages={messages} timeZone="UTC">
      <SearchIndexProgress.Provider value={o.readIndex ?? null}>
        <EngineContext.Provider
          value={{ engine, sync: o.sync ?? SYNC_SETTLED, demo: false, serverDemo: false }}
        >
          <Frame host={o.answers ? o.answers(host as FrameHost) : (host as FrameHost)} />
        </EngineContext.Provider>
      </SearchIndexProgress.Provider>
    </TextProvider>,
  );
  return { address };
}
const rail = () => within(screen.getByRole("navigation", { name: "Places" }));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("offers the calendar companion on the tablet rail in the mail-only app", () => {
  const tablet = fakeWindow("fold");
  tablet.resize(820, 1180);
  const { host } = fakeHost({
    engine: fakeMail([]).engine as OhmailEngine,
    service: "self",
    scope: "tablet",
    places: { ohbox: stub("ohbox", "the Ohbox") },
    above: MailGround,
    address: fakeAddress("#/ohbox"),
    window: tablet,
  });
  const Companion = () => <button>Open ohcal</button>;
  render(
    <TextProvider locale="en" messages={MESSAGES} timeZone="UTC">
      <CompanionSwitchContext.Provider value={Companion}>
        <Frame host={host} />
      </CompanionSwitchContext.Provider>
    </TextProvider>,
  );
  expect(screen.queryByRole("button", { name: "Open ohcal" }) !== null).toBe(true);
});

describe("the rail's foot, fed by the ground", () => {
  it("names the person and the count of their mailboxes, and the line leads to Settings' Mailboxes", async () => {
    const { address } = mount({
      mailboxes: async () => [mailbox("mila", "Mila Brunner"), mailbox("work", null)],
    });
    await answered();
    const line = rail().getByRole("button", { name: /Mila Brunner/ });
    expect(line.textContent).toContain("2 mailboxes");
    expect(line.textContent, "the address was drawn as the person's name").not.toContain(
      "mila@lichtgrat.example",
    );
    fireEvent.click(line);
    expect(address.read()).toBe("#/settings/mailboxes");
  });

  const roster = [
    mailbox("recent", "Recent Mailbox", 3),
    mailbox("work", null, 2),
    mailbox("first", "Primary Mailbox", 1),
  ];

  it.each([
    { kind: "profile name", displayName: "Morgan Rivera", label: "Morgan Rivera", letter: "M" },
    { kind: "sign-in email", displayName: null, label: "sign-in@example.invalid", letter: "S" },
  ])("uses the account’s $kind after multiple mailbox additions", async ({ displayName, label, letter }) => {
    mount({
      mailboxes: async () => roster,
      answers: (host) => ({
        ...host,
        session: {
          ...host.session,
          account: host.session.scope,
          accountAddress: "sign-in@example.invalid",
          accountDisplayName: displayName,
        },
      }),
    });
    await answered();
    const line = rail().getByRole("button", { name: (name) => name.startsWith(label) });
    expect(within(line).getByText(label, { exact: true })).toBeTruthy();
    expect(within(line).getByText(letter)).toBeTruthy();
    expect(within(line).getByText("3 mailboxes")).toBeTruthy();
  });

  it("names the oldest mailbox on a local account after multiple mailbox additions", async () => {
    mount({
      mailboxes: async () => roster,
      answers: (host) => ({
        ...host,
        device: { ...host.device, build: { ...host.device.build, surface: "desktop" } },
      }),
    });
    await answered();
    const line = rail().getByRole("button", { name: /Primary Mailbox/ });
    expect(within(line).getByText("P")).toBeTruthy();
    expect(within(line).getByText("3 mailboxes")).toBeTruthy();
  });

  it("names the account's address where no mailbox's facts are known", async () => {
    const { address } = mount({
      mailboxes: async () => [],
      answers: (host) => ({
        ...host,
        session: { ...host.session, account: host.session.scope, accountAddress: "person@example.invalid" },
      }),
    });
    await answered();
    const line = rail().getByRole("button", { name: /person@example\.invalid/ });
    expect(line.textContent).toContain("0 mailboxes");
    fireEvent.click(line);
    expect(address.read()).toBe("#/settings/mailboxes");
  });

  it("withholds the previous account's address when the frame changes owner", async () => {
    mount({
      mailboxes: async () => [],
      answers: (host) => ({
        ...host,
        session: { ...host.session, account: "previous-account", accountAddress: "previous@example.invalid" },
      }),
    });
    await answered();
    expect(rail().queryByText("previous@example.invalid")).toBeNull();
  });

  it("names the address only where the mailbox carries no name", async () => {
    mount({ mailboxes: async () => [mailbox("work", null)] });
    await answered();
    const line = rail().getByRole("button", { name: /work@lichtgrat\.example/ });
    expect(line.textContent).toContain("1 mailbox");
  });

  it("leads to the first section the host's Settings lists where it lists no Mailboxes, never to a section that is not there", async () => {
    /* A browser signed in to somebody's computer: the mail's own Settings, whose only listed section is the
       account's, the sign-out alone. */
    const settings = mailSettings({
      ...NO_PANE_PARTS,
      account: {
        useDoor: () => ({
          who: async () => ({ ok: false, word: "signed_out" }) as const,
          signOut: async () => "left" as const,
          toErase: () => undefined,
          toSignIn: () => undefined,
        }),
        password: NONE,
      },
    });
    if (settings === NONE) throw new Error("the mail's Settings was not made over the account's door");
    const { address } = mount({
      mailboxes: async () => [mailbox("mila", "Mila Brunner")],
      places: { ohbox: stub("ohbox", "the Ohbox"), settings },
      answers: (host) => ({
        ...host,
        capabilities: { ...host.capabilities, account: "signOutOnly" },
        features: { ...host.features, account: { name: "account", render: () => null } },
      }),
    });
    await answered();
    fireEvent.click(rail().getByRole("button", { name: /Mila Brunner/ }));
    expect(address.read(), "the line opened a section this Settings does not list").toBe(
      "#/settings/account",
    );
  });

  it("is withheld where the host hands no Settings: no line that leads nowhere", async () => {
    mount({
      mailboxes: async () => [mailbox("mila", "Mila Brunner")],
      places: { ohbox: stub("ohbox", "the Ohbox") },
    });
    await answered();
    expect(rail().queryByRole("button", { name: /Mila Brunner/ })).toBeNull();
  });

  it("Pull new mail is one press: a second press while the first is out rings nothing", async () => {
    const ring = ringOf();
    const menu = "Ohbox actions";
    mount({
      mailboxes: async () => [mailbox("mila", "Mila Brunner")],
      ring,
      places: {
        ohbox: {
          ...stub("ohbox", "the Ohbox"),
          panes: { kind: "wide", Wide: () => <ListMenu label={menu} mail /> },
        },
      },
    });
    await answered();
    const open = () => {
      fireEvent.click(screen.getByRole("button", { name: menu }));
      return within(screen.getByRole("menu", { name: menu })).getByRole("menuitem");
    };
    const pull = open();
    expect(pull.textContent).toContain(frameEn.sync.pull);
    fireEvent.click(pull);
    const pending = open();
    fireEvent.click(pending);
    await act(async () => {});
    expect(ring.requestPull).toHaveBeenCalledOnce();
    await act(async () => ring.answer());
    await answered();
    const ready = screen.queryByRole("menu", { name: menu });
    fireEvent.click(ready ? within(ready).getByRole("menuitem") : open());
    expect(ring.requestPull, "the flight never ended").toHaveBeenCalledTimes(2);
  });
});

describe("Pull new mail by key", () => {
  it("ignores a held pull key even after the previous request has finished", async () => {
    const ring = ringOf();
    mount({ mailboxes: async () => [mailbox("work", "Work")], ring });
    await answered();
    fireEvent.keyDown(document.body, { key: "p" });
    await act(async () => ring.answer());
    await answered();
    fireEvent.keyDown(document.body, { key: "p", repeat: true });
    expect(ring.requestPull).toHaveBeenCalledOnce();
    fireEvent.keyUp(document.body, { key: "p" });
    fireEvent.keyDown(document.body, { key: "p" });
    expect(ring.requestPull).toHaveBeenCalledTimes(2);
    await act(async () => ring.answer());
  });

  it("p pulls new mail, with the button's one flight: a second press while the first is out rings nothing", async () => {
    const ring = ringOf();
    mount({ mailboxes: async () => [mailbox("mila", "Mila Brunner")], ring });
    await answered();
    fireEvent.keyDown(document.body, { key: "p" });
    fireEvent.keyDown(document.body, { key: "p" });
    await act(async () => {});
    expect(ring.requestPull, "p rang once while its first pull was out").toHaveBeenCalledOnce();
    await act(async () => ring.answer());
    await answered();
    fireEvent.keyDown(document.body, { key: "p" });
    await act(async () => {});
    expect(ring.requestPull, "the flight never ended").toHaveBeenCalledTimes(2);
  });
});

describe("the rail's way to write", () => {
  it("prints its key where the host hands the place that writes, and none where it does not", async () => {
    mount({
      mailboxes: async () => [],
      places: { ohbox: stub("ohbox", "the Ohbox"), write: stub("write", "Write") },
    });
    await answered();
    const write = rail().getByRole("button", { name: /Write/ });
    expect(write.getAttribute("aria-keyshortcuts")).toBe("c");
    cleanup();
    mount({ mailboxes: async () => [] });
    await answered();
    expect(rail().getByRole("button", { name: /Write/ }).getAttribute("aria-keyshortcuts")).toBeNull();
  });
});
describe("sync activity", () => {
  const active = (id: string, more: Partial<MailboxFacts> = {}): MailboxFacts => ({
    ...mailbox(id, id),
    status: "connected",
    createdAt: new Date().toISOString(),
    ...more,
  });
  function show(
    rows: MailboxFacts[],
    percent?: number,
    pause?: "stale" | "stopped" | "failing" | "ownerLost" | "standingDown",
  ) {
    const list = vi.fn(async () => ({ ok: true, value: rows }));
    const resync = vi.fn(async () => ({ ok: true, value: null }));
    const ring = ringOf();
    const { address } = mount({
      ring,
      mailboxes: async () => rows,
      readIndex: async () => percent ?? null,
      sync: {
        ...SYNC_SETTLED,
        terminal: pause === "stopped",
        ownerLost: pause === "ownerLost",
        standingDown: pause === "standingDown",
        failures: pause === "failing" ? SYNC_FAILURE_STREAK : 0,
      },
      answers: (host) => ({
        ...host,
        reads: {
          ...host.reads,
          copyAge:
            pause === "stale"
              ? async () => ({ state: "stale", asOf: new Date(Date.now() - 600000).toISOString() })
              : NONE,
        },
        device: { ...host.device, build: { ...host.device.build, surface: "desktop" } },
        wires: {
          ...host.wires,
          mailboxes: { list, resync } as unknown as MailboxesWire,
        },
      }),
    });
    return { list, ring, address, resync };
  }
  const trigger = () => rail().getByRole("button", { name: /Pull new mail|Loading mail/ });
  const details = () => rail().getByRole("button", { name: "Sync activity" });
  const panel = () => within(screen.getByRole("dialog", { name: "Sync activity" }));

  it("preserves the mail trigger and open activity card markup", async () => {
    show([active("work")]);
    await answered();
    fireEvent.click(details());
    await answered();
    const card = await screen.findByRole("dialog", { name: "Sync activity" });
    const trigger = details().closest(".oh-sync-rail")!;
    const { createHash } = await import("node:crypto");
    const stable = (trigger.outerHTML + card.outerHTML)
      .replace(/«r[0-9a-z]+»/g, "id")
      .replace(/_r_[a-z0-9]+_/g, "id");
    expect(createHash("sha256").update(stable).digest("hex")).toMatchInlineSnapshot(
      `"0e91b214bec2a61de3ef49f0875d9e1856140691c6f0fe6f5d583646d592b588"`,
    );
  });

  it("preserves the activity footer markup after one mailbox fails", async () => {
    const row = active("Work", { syncBlockedReason: "provider_unavailable" });
    const pull = {
      available: true,
      pulling: false,
      pull: vi.fn(),
      result: { key: "pullMailboxFailed", mailboxId: row.id },
    };
    const { address } = mount({
      mailboxes: async () => [row],
      places: {
        ohbox: {
          ...stub("ohbox", ""),
          panes: { kind: "wide", Wide: () => <SyncActivity header pull={pull} /> },
        },
        settings: stub("settings", "Settings"),
      },
    });
    await answered();
    fireEvent.click(screen.getByRole("button", { name: "Sync activity" }));
    await answered();
    const card = screen.getByRole("dialog", { name: "Sync activity" });
    const footer = card.querySelector(".sync-footer")!;
    const failed = footer.previousElementSibling!;
    expect(failed.textContent).toContain("Mailboxes");
    const { createHash } = await import("node:crypto");
    const stable = (failed.outerHTML + footer.outerHTML)
      .replace(/«r[0-9a-z]+»/g, "id")
      .replace(/_r_[a-z0-9]+_/g, "id");
    expect(createHash("sha256").update(stable).digest("hex")).toBe(
      "be386be963ffac23161f6a7899bcf65c68c5785b5e9a3dd9205754ca06f5f00a",
    );
    fireEvent.click(failed);
    expect(address.read()).toContain("mailboxes");
    expect(address.read()).toContain(row.id);
    expect(pull.pull).not.toHaveBeenCalled();
  });

  const formatCount = new Intl.NumberFormat("en").format;
  const filing = (due: number, deferred = 0) => ({
    due,
    deferred,
    oldestPendingAt: null,
    nextAttemptAt: null,
    attempts: 0,
    lastRefusalClass: null,
    asOf: new Date().toISOString(),
    lastCycleAt: null,
  });

  it.each([
    ["en", "Pull new mail", "Sync activity", "Sign-in · A mailbox could not sync."],
    [
      "de",
      "Neue Mails abrufen",
      "Synchronisierung",
      "Anmeldung · Ein Postfach konnte nicht synchronisiert werden.",
    ],
  ] as const)(
    "describes the closed sync control until recovery in %s",
    async (locale, name, title, description) => {
      let row = active("Work");
      let wake: () => void;
      mount({
        locale,
        ring: ringOf(),
        mailboxes: async () => [row],
        answers: (host) => ({
          ...host,
          signals: {
            ...host.signals,
            wake: {
              subscribe(woke) {
                wake = () => woke("foreground");
                return () => {};
              },
            },
          },
        }),
      });
      await answered();
      const button = screen.getByRole("button", { name });
      const healthy = () => {
        expect(button.dataset.tip).toBe(name);
        expect(screen.getByRole("button", { name: title }).getAttribute("aria-haspopup")).toBe("dialog");
        expect(button.hasAttribute("aria-describedby")).toBe(false);
      };
      healthy();
      row = active("Work", { status: "error", errorCode: "auth" });
      act(() => wake());
      await answered();
      expect(button.querySelector(".oh-sync-problem")).toBeTruthy();
      expect(screen.queryByRole("button", { name, description })).toBeTruthy();
      expect(button.dataset.tip).toContain(description);
      row = active("Work");
      act(() => wake());
      await answered();
      healthy();
    },
  );

  it("shares a single request between p and the rail and reports a refused check inline", async () => {
    const { ring } = show([active("Work")]);
    await answered();
    const button = trigger();
    button.focus();
    fireEvent.keyDown(button, { key: "p" });
    expect(button.querySelector(".oh-railentry-name")?.textContent).toBe("Checking");
    expect(button.dataset.tip).toBe(frameEn.sync.pulling);
    fireEvent.click(button);
    expect(ring.requestPull).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => ring.answer());
    await answered();
    expect(button.querySelector(".oh-railentry-name")?.textContent).toBe("Couldn’t check");
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(ring.requestPull).toHaveBeenCalledTimes(2);
    await act(async () => ring.answer());
  });

  it("links from the card to all mailboxes without pulling or selecting one", async () => {
    const row = active("Primary", { displayName: "Personal" });
    const { address, ring } = show([row]);
    await answered();
    fireEvent.click(details());
    await answered();
    expect(panel().getByTitle(row.address).textContent).toBe(row.address);
    expect(panel().queryByText("Personal")).toBeNull();
    fireEvent.click(panel().getByRole("link", { name: "More info" }));
    expect(address.read()).toBe("#/settings/mailboxes");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(ring.requestPull).not.toHaveBeenCalled();
  });

  it("lists each current mailbox, only due filing and one desktop index", async () => {
    const due = 38;
    show(
      [
        active("Finished"),
        active("Filing now", { filing: filing(due) }),
        active("Removed", { status: "disabled", filing: filing(22) }),
        active("On hold", { filing: filing(0, 10) }),
      ],
      62,
    );
    await answered();
    fireEvent.click(details());
    await answered();
    expect(panel().getByText(`Filing ${due}`)).toBeTruthy();
    expect(panel().getByText("Indexing 62%")).toBeTruthy();
    expect(panel().getByText(active("Finished").address)).toBeTruthy();
    expect(panel().getByText(active("On hold").address)).toBeTruthy();
    expect(panel().queryByText(/Removed|Filing 10|Filing 22/)).toBeNull();
  });

  it("shows measured loads, never substitutes a missing count or total, and keeps a finished copy out of progress", async () => {
    const copy = { messageCount: 12400, hostedMessageCount: 31000 };
    const soFar = 3846;
    show([
      active("Copy", copy),
      active("New", { messageCount: soFar, initialImportCompletedAt: null }),
      active("Starting", { initialImportCompletedAt: null }),
      active("Done", { messageCount: 48, hostedMessageCount: 48 }),
    ]);
    await answered();
    fireEvent.click(details());
    await answered();
    expect(
      panel().getByText(`${formatCount(copy.messageCount)} of ${formatCount(copy.hostedMessageCount)}`),
    ).toBeTruthy();
    expect(panel().getByText(`${formatCount(soFar)} so far`)).toBeTruthy();
    expect(panel().getByText(active("Starting").address)).toBeTruthy();
    expect(panel().getByText(active("Done").address)).toBeTruthy();
    expect(panel().queryByText(/^0 |%|48 of 48/)).toBeNull();
  });

  it.each([
    ["ownerLost", "Account unconfirmed", "Account unconfirmed"],
    ["standingDown", "Account unavailable", "Account unavailable"],
    ["stale", "Out of date", "Mail on this device is out of date"],
    ["stopped", "Signed out", "Signed out on this device"],
    ["failing", "Can’t reach ohmail", "Can’t reach ohmail"],
  ] as const)(
    "withholds frozen progress and motion while the desktop is %s",
    async (pause, label, reason) => {
      const partial = { messageCount: 60, hostedMessageCount: 100, initialImportCompletedAt: null };
      const lastSyncAt = new Date(Date.now() - 70000).toISOString();
      const rows = [active("Partial", { ...partial, lastSyncAt }), active("Other", { lastSyncAt })];
      if (pause === "stopped") rows.push(active("Work", { status: "error", errorCode: "auth" }));
      show(rows, undefined, pause);
      await answered();
      expect(trigger().querySelector(".oh-railentry-name")?.textContent).toBe(label);
      expect(trigger().hasAttribute("data-pull-active")).toBe(false);
      expect(trigger().querySelector(".oh-sync-meter")).toBeNull();
      fireEvent.click(details());
      await answered();
      expect(panel().getByText(active("Partial").address)).toBeTruthy();
      expect(panel().getByText(reason)).toBeTruthy();
      expect(panel().getAllByText("Checked 1 min ago")).toHaveLength(2);
      expect(panel().queryByText("Paused")).toBeNull();
      expect(panel().queryByText(/Live|Loading mail/)).toBeNull();
      const frozen = `${partial.messageCount} of ${partial.hostedMessageCount}`;
      expect(panel().queryByText(frozen, { exact: false })).toBeNull();
      if (pause === "stopped") expect(panel().getByRole("button", { name: "Sign in" })).toBeTruthy();
    },
  );

  it("keeps a settled window quiet even when older mail is on the server", async () => {
    show([
      active("Window", { lastSyncAt: new Date().toISOString(), messageCount: 50, hostedMessageCount: 100 }),
    ]);
    await answered();
    expect(trigger().textContent).toBe("Pull new mail");
    fireEvent.click(details());
    await answered();
    expect(panel().getByText(active("Window").address)).toBeTruthy();
    expect(panel().getByText("Checked just now")).toBeTruthy();
    expect(panel().queryByText(/Loading mail|50 of 100/)).toBeNull();
    expect(panel().getByRole("menuitem", { name: "Pull new mail" })).toBeTruthy();
  });

  it("keeps the overall fraction in the pill while another mailbox is filing", async () => {
    const first = { messageCount: 30, hostedMessageCount: 100, initialImportCompletedAt: null };
    const second = { messageCount: 70, hostedMessageCount: 100, initialImportCompletedAt: null };
    const filed = { messageCount: 50, hostedMessageCount: 50, filing: filing(3) };
    const done = first.messageCount + second.messageCount + filed.messageCount;
    const total = first.hostedMessageCount + second.hostedMessageCount + filed.hostedMessageCount;
    show([active("First", first), active("Second", second), active("Filed", filed)]);
    await answered();
    expect(trigger().querySelector(".oh-railentry-name")?.textContent).toBe("150 of 250");
    expect(trigger().dataset.tip).toContain("Loading mail");
    expect(trigger().dataset.tip).toContain("60%");
    expect(trigger().querySelector<HTMLElement>(".oh-sync-fill")!.style.transform).toBe("scaleX(0.6)");
    const description = trigger().getAttribute("aria-describedby");
    expect(description && document.getElementById(description)?.textContent).toBe(
      "Loading mail · 150 of 250 · 60%",
    );
    fireEvent.click(details());
    await answered();
    expect(panel().getByText(`${formatCount(done)} of ${formatCount(total)} messages`)).toBeTruthy();
    expect(panel().getByText(`Filing ${filed.filing.due}`)).toBeTruthy();
  });

  it("keeps every known total when a mailbox without one is added mid-sync", async () => {
    vi.useFakeTimers();
    try {
      const first = { messageCount: 1200, hostedMessageCount: 3000, initialImportCompletedAt: null };
      const second = { messageCount: 2400, hostedMessageCount: 4800, initialImportCompletedAt: null };
      const rows = [active("First", first), active("Second", second)];
      show(rows);
      await answered();
      fireEvent.click(details());
      await answered();
      const done = first.messageCount + second.messageCount;
      const total = first.hostedMessageCount + second.hostedMessageCount;
      const percent = Math.floor((done * 100) / total);
      const whole = `${formatCount(done)} of ${formatCount(total)} messages`;
      expect(panel().getByText(whole)).toBeTruthy();

      rows.push(active("Added", { messageCount: 7, initialImportCompletedAt: null }));
      await act(async () => vi.advanceTimersByTimeAsync(5000));
      await answered();
      expect(panel().getByText("7 so far")).toBeTruthy();
      expect(document.querySelector(".sync-total")?.textContent).toContain(whole + " · 1 mailbox counting");
      expect(panel().getByText("· 1 mailbox counting")).toBeTruthy();
      expect(trigger().querySelector(".oh-railentry-name")?.textContent).toBe(
        `${formatCount(done)} of ${formatCount(total)}`,
      );
      expect(trigger().dataset.tip).toContain("Loading mail");
      expect(trigger().dataset.tip).toContain(`${percent}%`);
      expect(
        parseFloat(
          trigger().querySelector<HTMLElement>(".oh-sync-fill")!.style.transform.slice("scaleX(".length),
        ),
      ).toBeCloseTo(done / total, 6);
      for (const box of [first, second]) {
        expect(
          panel().getByText(`${formatCount(box.messageCount)} of ${formatCount(box.hostedMessageCount)}`),
        ).toBeTruthy();
      }
      expect(document.querySelectorAll(".sync-entry .oh-sync-meter")).toHaveLength(2);
      expect(document.querySelectorAll(".sync-total .oh-sync-meter")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens the refused mailbox from the only problem action", async () => {
    const { address } = show([
      active("Work", { status: "error", errorCode: "auth", initialImportCompletedAt: null }),
    ]);
    await answered();
    fireEvent.click(details());
    await answered();
    expect(panel().getByText("Waiting for sign-in")).toBeTruthy();
    expect(panel().queryByText("Loading mail")).toBeNull();
    fireEvent.click(panel().getByRole("button", { name: "Sign in" }));
    expect(address.read()).toContain("mailboxes");
    expect(address.read()).toContain("Work");
  });

  it("reports the Cloud check, never the local pull or an invalid or future clock", async () => {
    const now = Date.now();
    const lastSyncAt = new Date(now).toISOString();
    show([
      active("Hosted", { lastSyncAt, hostedLastSyncAt: new Date(now - 70000).toISOString() }),
      active("Pending", { lastSyncAt, hostedLastSyncAt: null }),
      active("Invalid", { lastSyncAt: "invalid" }),
      active("Ahead", { lastSyncAt: new Date(now + 60000).toISOString() }),
    ]);
    await answered();
    fireEvent.click(details());
    await answered();
    expect(
      panel()
        .getAllByText(/Checked|Live/)
        .map((el) => el.textContent),
    ).toEqual(["Checked 1 min ago"]);
    expect(panel().getByText("Not checked yet")).toBeTruthy();
    expect(panel().getAllByText("Check time unavailable")).toHaveLength(2);
  });

  it("ages the last check even if the open card cannot refresh", async () => {
    vi.useFakeTimers();
    try {
      const lastSyncAt = new Date(Date.now() - 59000).toISOString();
      const { list } = show([active("Work", { lastSyncAt })], undefined, "failing");
      list.mockRejectedValue(new Error("Offline"));
      await answered();
      fireEvent.click(details());
      await answered();
      expect(panel().getByText("Checked just now")).toBeTruthy();
      await act(async () => vi.advanceTimersByTimeAsync(2000));
      expect(panel().getByText("Checked 1 min ago")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("allows a server clock just ahead without inventing a live connection", async () => {
    const lastSyncAt = new Date(Date.now() + 3000).toISOString();
    show([
      active("Current", { lastSyncAt, fetching: { behind: false, since: lastSyncAt } }),
      active("Local", { lastSyncAt, fetching: null }),
    ]);
    await answered();
    fireEvent.click(details());
    await answered();
    expect(panel().getByText("Live")).toBeTruthy();
    expect(panel().getByText("Checked just now")).toBeTruthy();
    expect(panel().queryByText("Check time unavailable")).toBeNull();
  });

  it.each(["updating", "catching_up", "delayed"] as const)(
    "reports %s once and keeps check ages",
    async (state) => {
      const lastSyncAt = new Date(Date.now() - 70000).toISOString();
      const service = { state, since: lastSyncAt, until: null };
      show([active("First", { service, lastSyncAt }), active("Other", { service, lastSyncAt })]);
      await answered();
      fireEvent.click(details());
      await answered();
      expect(panel().getByText("Mail checks delayed")).toBeTruthy();
      expect(panel().getAllByText("Checked 1 min ago")).toHaveLength(2);
      expect(panel().queryByRole("button", { name: "Try again" })).toBeNull();
      expect(panel().getByRole("menuitem", { name: "Pull new mail" })).toBeTruthy();
    },
  );

  it("counts mixed problems without counting removed mailboxes or blaming one server for both", async () => {
    show([
      active("First"),
      active("Missing", { status: "error", errorCode: "auth" }),
      active("Down", { status: "error", errorCode: "connect" }),
      active("Removed", { status: "disabled" }),
    ]);
    await answered();
    expect(trigger().querySelector(".oh-railentry-name")?.textContent).toBe("2 of 3 affected");
  });

  it("puts an unreachable server first and retries only that mailbox", async () => {
    const { resync, ring } = show([
      active("Other"),
      active("Slow", { unreachableSince: new Date().toISOString(), errorCode: "timeout" }),
    ]);
    await answered();
    expect(trigger().querySelector(".oh-railentry-name")?.textContent).toBe("1 of 2 unreachable");
    expect(trigger().querySelector(".oh-sync-problem")).toBeTruthy();
    fireEvent.click(details());
    await answered();
    expect(panel().getAllByText(/Slow|Other/)[0]!.textContent).toBe(active("Slow").address);
    expect(panel().getByText("Can’t reach the server: timed out")).toBeTruthy();
    fireEvent.click(panel().getByRole("button", { name: "Try again" }));
    await answered();
    expect(resync.mock.calls).toEqual([["Slow"]]);
    expect(ring.requestPull).not.toHaveBeenCalled();
  });

  it("shows sign-in before an active load and never counts a blocked mailbox as live", async () => {
    show([
      active("First", { messageCount: 4, hostedMessageCount: 10, initialImportCompletedAt: null }),
      active("Expired", { status: "error", errorCode: "auth", errorDetail: "OAUTH_INVALID_GRANT" }),
      active("Missing", {
        syncBlockedReason: "awaiting_credentials",
        syncBlockedSince: new Date().toISOString(),
      }),
    ]);
    await answered();
    expect(trigger().textContent).toContain("2 need sign-in");
    fireEvent.click(details());
    await answered();
    expect(
      panel()
        .getAllByText(/^(First|Expired|Missing)@/)
        .map((el) => el.textContent),
    ).toEqual(["Expired", "Missing", "First"].map((id) => active(id).address));
    expect(panel().getAllByRole("button", { name: "Sign in" })).toHaveLength(2);
    expect(panel().queryByText("Live")).toBeNull();
  });

  it("requests counts only while open and returns the keys to the trigger on Escape", async () => {
    vi.useFakeTimers();
    try {
      const { list, ring } = show([active("Quiet")]);
      await answered();
      await act(async () => vi.advanceTimersByTimeAsync(15000));
      expect(list).not.toHaveBeenCalled();
      const button = details();
      button.focus();
      fireEvent.click(button);
      await answered();
      expect(list).toHaveBeenCalledWith({ counts: true });
      expect(ring.requestPull).not.toHaveBeenCalled();
      const action = panel().getByRole("menuitem", { name: "Pull new mail" });
      expect(document.activeElement).toBe(action);
      expect(panel().getByText(active("Quiet").address)).toBeTruthy();
      expect(panel().getByText("Not checked yet")).toBeTruthy();
      await act(async () => vi.advanceTimersByTimeAsync(15000));
      expect(list.mock.calls.length).toBeGreaterThan(1);
      fireEvent.keyDown(action, { key: "Escape" });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(button);
      list.mockClear();
      await act(async () => vi.advanceTimersByTimeAsync(30000));
      expect(list).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("p pulls immediately with the card open too", async () => {
    const { ring } = show([active("Quiet")]);
    await answered();
    const keyboard = userEvent.setup();
    details().focus();
    await keyboard.keyboard("{Enter}");
    await answered();
    fireEvent.keyDown(panel().getByRole("menuitem"), { key: "p" });
    expect(ring.requestPull).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => ring.answer());
  });
});
