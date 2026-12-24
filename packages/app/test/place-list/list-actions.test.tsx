/** @vitest-environment jsdom */
/**
 * THE TWO QUICK ACTIONS OF A LIST'S HEAD: Receipts, News and Action show Pull new mail and Mark all read as buttons of
 * their own, with no menu before them, in every window. Each says beside its name what there is to know: when mail was
 * last checked, that a check is running, that a mailbox could not be checked, or why there is nothing to mark.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailboxFacts } from "@ohmail/app-logic/mail-state";
import type { OhmailEngine } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import type { PlaceEntry } from "../../src/frame/contract.js";
import { Frame } from "../../src/frame/Frame.js";
import { NONE } from "../../src/host/index.js";
import { keySheetOver } from "../../src/keys/sheet/index.js";
import { MailGround, mailPlaces, mailReader } from "../../src/mail/index.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { bodyDouble, fakeMail, letter } from "../reader/support/mail.js";
import { fakeHost } from "../support/fake-host.js";
import { fakeAddress, fakeWindow } from "../support/fake-window.js";

const wordsOf = (files: Record<string, Record<string, unknown>>) =>
  Object.assign({}, ...Object.values(files)) as Messages;
const WORDS = {
  en: wordsOf(import.meta.glob("../../messages/*.en.json", { eager: true, import: "default" })),
  de: wordsOf(import.meta.glob("../../messages/*.de.json", { eager: true, import: "default" })),
};

const at = (day: number) => new Date(Date.UTC(2026, 10, day, 9)).toISOString();
const mail = (id: string, day: number, over: Partial<EngineMessage>) =>
  letter(id, { subject: `Letter ${id}`, date: at(day), arrivedAt: at(day), unread: true, ...over });
const LETTERS = [
  mail("n1", 12, { folder: "ohmail/News" }),
  mail("n2", 11, { folder: "ohmail/News" }),
  mail("r1", 12, { folder: "ohmail/Receipts" }),
  mail("r2", 11, { folder: "ohmail/Receipts" }),
  ...["a1", "a2"].map((id, k) =>
    mail(id, 12 - k, {
      folder: "ohmail/News",
      needsAction: { place: "ohmail/News", reason: "Approve the cover", deadline: null },
    }),
  ),
];
const ACTION_ON = { "settings:acct-1": { id: "acct-1", needsActionOn: true, needsActionExcluded: 0 } };
const READ = LETTERS.map((m) => ({ ...m, unread: false }));

const box = (over: Partial<MailboxFacts> = {}) =>
  ({
    id: "work",
    address: "work@example.org",
    displayName: "Work",
    status: "connected",
    errorCode: null,
    disabledReason: null,
    syncBlockedReason: null,
    syncBlockedSince: null,
    lastSyncAt: new Date(Date.now() - 60_000).toISOString(),
    createdAt: at(2),
    organizerRole: "organizer",
    organizedBy: null,
    organizerChecked: true,
    organizeConsentedAt: at(2),
    initialImportCompletedAt: at(2),
    ...over,
  }) as MailboxFacts;

const PLACES = [
  { place: "Receipts", first: "#/receipts", de: "Belege", ids: "r1,r2" },
  { place: "News", first: "#/reads", de: "News", ids: "n1,n2" },
  { place: "Action", first: "#/action", de: "Aktion", ids: "a1,a2" },
] as const;

/** Settings stands as a place to land in. */
const SETTINGS: PlaceEntry = {
  id: "settings",
  body: "settings",
  rail: null,
  panes: { kind: "wide", Wide: () => <p>Settings</p> },
};

interface Seated {
  first: string;
  lang?: "en" | "de";
  letters?: readonly EngineMessage[];
  window?: ReturnType<typeof fakeWindow>;
  canPull?: boolean;
  boxes?: () => MailboxFacts[];
}

function seat({ first, lang = "en", letters = LETTERS, window, canPull = true, boxes }: Seated) {
  const fake = fakeMail(letters, [], {}, ACTION_ON);
  const address = fakeAddress(first);
  const pulls: Array<(answer: unknown) => void> = [];
  Object.assign(fake.engine, {
    pullAvailable: () => canPull,
    requestPull: () => new Promise((done) => pulls.push(done)),
    syncOnce: async () => undefined,
  });
  const { host } = fakeHost({
    engine: fake.engine as OhmailEngine,
    service: "self",
    scope: "acct-1",
    places: { ...mailPlaces(), settings: SETTINGS },
    above: MailGround,
    reader: mailReader({ body: bodyDouble().body, look: NONE }),
    window: window ?? fakeWindow("desktop"),
    mailboxes: boxes ? async () => boxes() : NONE,
    address,
  });
  render(
    <TextProvider locale={lang} messages={WORDS[lang]} timeZone="Europe/Zurich">
      <Frame
        host={{
          ...host,
          features: { ...host.features, overs: { ...host.features.overs, keys: keySheetOver } },
        }}
      />
    </TextProvider>,
  );
  return { mail: fake, address, pulls };
}

const headOf = (name: string) =>
  within(screen.getByRole("heading", { level: 1, name }).closest<HTMLElement>(".oh-listhead")!);
const describedBy = (button: HTMLElement) =>
  document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent ?? "";
const isOff = (button: HTMLElement) => button.getAttribute("aria-disabled") === "true";
const settled = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Zurich",
  });

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
  HTMLElement.prototype.scrollTo ??= () => undefined;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe.each(PLACES)("the head of $place", ({ place, first, de, ids }) => {
  it.each(["desktop", "land", "phone"] as const)("holds the two actions and no menu: %s", async (room) => {
    seat({ first, window: fakeWindow(room) });
    await settled();
    const head = headOf(place);
    const buttons = head
      .getAllByRole("button")
      .filter((button) => button.closest(".oh-listhead-aside"))
      .map((button) => button.getAttribute("aria-label"));
    expect(buttons).toEqual(["Pull new mail", "Mark all 2 unread messages read"]);
    expect(head.queryByRole("button", { name: "List" })).toBeNull();
    expect(document.querySelector('.oh-listhead [aria-haspopup="menu"]')).toBeNull();
  });

  it("names both in German, hint and all", async () => {
    seat({ first, lang: "de" });
    await settled();
    const head = headOf(de);
    expect(head.getByRole("button", { name: "Neue Mails abrufen" }).dataset.tip).toBe("Neue Mails abrufen");
    const all = head.getByRole("button", { name: "Alle 2 ungelesenen Nachrichten als gelesen markieren" });
    expect(all.dataset.tip).toBe("Alle 2 als gelesen markieren");
    cleanup();
    seat({ first, lang: "de", letters: READ });
    await settled();
    const off = headOf(de).getByRole("button", { name: "Alles als gelesen markieren" });
    expect(isOff(off)).toBe(true);
    expect(off.dataset.tip).toBe("Alles als gelesen markieren · Keine ungelesenen Mails");
  });

  it("marks everything read, and Undo turns it back", async () => {
    const { mail } = seat({ first });
    await settled();
    const button = headOf(place).getByRole("button", { name: "Mark all 2 unread messages read" });
    await act(async () => fireEvent.click(button));
    const marked = () =>
      mail.mutations.filter((m) => m.kind === "mark_seen") as { messageIds: string[]; unread: boolean }[];
    expect(marked().map((m) => [m.messageIds.join(","), m.unread])).toEqual([[ids, false]]);
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Undo" })));
    expect(marked().map((m) => [m.messageIds.join(","), m.unread])).toEqual([
      [ids, false],
      [ids, true],
    ]);
  });

  it("says why there is nothing to mark, still takes the keys, and sends nothing", async () => {
    const { mail } = seat({ first, letters: READ });
    await settled();
    const button = headOf(place).getByRole<HTMLButtonElement>("button", { name: "Mark all read" });
    expect(isOff(button)).toBe(true);
    expect(button.dataset.tip).toBe("Mark all read · No unread mail");
    expect(describedBy(button)).toBe("No unread mail");
    button.focus();
    expect(document.activeElement).toBe(button);
    const before = mail.mutations.length;
    fireEvent.click(button);
    expect(mail.mutations.slice(before)).toEqual([]);
  });

  it("shows no way to pull where nothing can", async () => {
    seat({ first, canPull: false });
    await settled();
    expect(headOf(place).queryByRole("button", { name: "Pull new mail" })).toBeNull();
    expect(headOf(place).getByRole("button", { name: "Mark all 2 unread messages read" })).toBeTruthy();
  });

  it("pulls once, says it is checking, and takes no second press", async () => {
    const { pulls } = seat({ first });
    await settled();
    const button = headOf(place).getByRole("button", { name: "Pull new mail" });
    fireEvent.click(button);
    expect(pulls).toHaveLength(1);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(isOff(button)).toBe(true);
    expect(button.dataset.tip).toBe("Pull new mail · Checking…");
    expect(describedBy(button)).toBe("Checking…");
    fireEvent.click(button);
    expect(pulls).toHaveLength(1);
  });

  it("opens the keyboard shortcuts with ?", async () => {
    seat({ first });
    await settled();
    fireEvent.keyDown(document.body, { key: "?" });
    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
  });
});

describe("Pull new mail in a list's head", () => {
  it("says when mail was last checked, and says the new time once a pull has found it", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 10, 20, 9, 30) });
    const facts = [box({ lastSyncAt: new Date(Date.now() - 5 * 60_000).toISOString() })];
    const { pulls } = seat({ first: "#/receipts", boxes: () => facts });
    await act(async () => void (await vi.advanceTimersByTimeAsync(10)));
    const button = headOf("Receipts").getByRole("button", { name: "Pull new mail" });
    const first = `Checked ${clock(facts[0]!.lastSyncAt!)}`;
    expect(button.dataset.tip).toBe(`Pull new mail · ${first}`);
    expect(describedBy(button)).toBe(first);
    fireEvent.click(button);
    expect(button.dataset.tip).toBe(`Pull new mail · ${first} · Checking…`);
    const requestedAt = new Date().toISOString();
    await act(async () => {
      pulls[0]!({ requested: 1, mailboxes: [{ id: "work", requestedAt }] });
      await vi.advanceTimersByTimeAsync(1_000);
      facts[0] = box({ lastSyncAt: new Date().toISOString() });
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(describedBy(button)).toContain(`Checked ${clock(facts[0]!.lastSyncAt!)}`);
    expect(describedBy(button)).not.toContain(first);
  });

  it("drops the time once nothing has vouched for it for a while", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 10, 20, 9, 30) });
    let reachable = true;
    seat({
      first: "#/reads",
      boxes: () => {
        if (!reachable) throw new Error("offline");
        return [box()];
      },
    });
    await act(async () => void (await vi.advanceTimersByTimeAsync(10)));
    const button = headOf("News").getByRole("button", { name: "Pull new mail" });
    expect(describedBy(button)).toMatch(/^Checked /);
    reachable = false;
    await act(async () => void (await vi.advanceTimersByTimeAsync(3 * 60_000)));
    expect(describedBy(button)).toBe("");
    expect(button.dataset.tip).toBe("Pull new mail");
  });

  it("shows another sign and leads to the mailbox that could not be checked", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 10, 20, 9, 30) });
    const facts = [box()];
    const { pulls, address } = seat({ first: "#/action", boxes: () => facts });
    await act(async () => void (await vi.advanceTimersByTimeAsync(10)));
    const button = headOf("Action").getByRole("button", { name: "Pull new mail" });
    const refresh = button.querySelector("svg")!.innerHTML;
    fireEvent.click(button);
    await act(async () => {
      facts[0] = box({ status: "error", errorCode: "connect" });
      pulls[0]!({ requested: 1, mailboxes: [{ id: "work", requestedAt: new Date().toISOString() }] });
      await vi.advanceTimersByTimeAsync(4_500);
    });
    const failed = headOf("Action").getByRole("button", { name: "Couldn’t check · Open Mailboxes" });
    expect(failed).toBe(button);
    expect(failed.dataset.tip).toContain("Couldn’t check · Open Mailboxes");
    expect(isOff(failed)).toBe(false);
    expect(failed.querySelector("svg")!.innerHTML).not.toBe(refresh);
    fireEvent.click(failed, { detail: 1 });
    expect(address.read()).toBe("#/settings/mailboxes?mailbox=work");
    expect(pulls).toHaveLength(1);
    /* The second half of a double press never reaches what the first one put under the pointer. */
    const heard = vi.fn();
    document.body.addEventListener("click", heard);
    fireEvent.click(document.body, { detail: 2 });
    document.body.removeEventListener("click", heard);
    expect(heard).not.toHaveBeenCalled();
    await act(async () => void (await vi.advanceTimersByTimeAsync(400)));
  });
});
