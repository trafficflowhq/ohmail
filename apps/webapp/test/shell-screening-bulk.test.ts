/** @vitest-environment jsdom */
import { fireEvent, render, within } from "@testing-library/react";
import type { EngineMessage, EngineMutation, RuleEntity } from "@ohmail/wire";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { UNDO_MS } from "@ohmail/app-logic/press/routing-undo";
import { FOLDER_OF_VIEW, MutationRejectedError } from "@ohmail/client-engine";
import { FixturesAdapter } from "@ohmail/testing/adapter";
import { Row } from "@ohmail/ui/mail";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import messages from "../messages/en.json";
import { personalAt } from "../../../test/support/fixture-credentials.js";
import { cursorRow, ohboxRows, openRow, reportSays } from "./ohbox/_finders.js";

/**
 * TWO CLAIMS THE SHELL MAKES, DRIVEN THROUGH THE SHELL.
 *
 *   · clicking a sender's name or address IN A LIST opens their screening, and
 *     choosing a destination puts the right thing on the wire. `sender-screening.test.ts`
 *     pins the mutation planning; this pins the part that only exists once it is wired: a
 *     capture-phase handler on the stage, one for every view, that must not be swallowed
 *     by the row's own click.
 *   · marking a multi-selection read is ONE request for N messages, not N requests.
 *     The engine mutation and the 200-id cap were built and tested with that change; what nobody
 *     had asserted is that the affordance dispatches once.
 *
 * Both count mutations at the ADAPTER, which is the last thing before the wire. Counting
 * calls to a React callback would prove only that the callback was called.
 */

// See `sync-liveness-shell.test.ts` for why React is published as a global.
(globalThis as unknown as { React: unknown }).React = React;
process.env.NEXT_PUBLIC_API_BASE = "/api";

// jsdom ships no `CSS` object, and the shell uses `CSS.escape` to find a row by id — the
// same call every browser has had since 2016. Supplying it keeps the test honest about
// which code path runs rather than routing around it.
(globalThis as unknown as { CSS: { escape: (s: string) => string } }).CSS ??= {
  escape: (v: string) => String(v).replace(/["\\]/g, "\\$&"),
};

const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
/** Every mutation the demo adapter was asked to perform, in order. */
let sent: EngineMutation[] = [];

function setViewport(mobile: boolean): void {
  (window as unknown as { matchMedia: (q: string) => MediaQueryList }).matchMedia = (query: string) =>
    ({
      matches: mobile && query.includes("max-width"),
      media: query, onchange: null,
      addListener() {}, removeListener() {},
      addEventListener() {}, removeEventListener() {},
      dispatchEvent() { return false; },
    }) as unknown as MediaQueryList;
}

async function unmount(): Promise<void> {
  if (root) await act(async () => { root!.unmount(); });
  host?.remove();
  root = null;
  host = null;
}

/** The module a mount imports, so the warm-up loads exactly it. */
const shellModule = () => import("./_mail-shell.js");

async function mountShell(): Promise<void> {
  await unmount();
  const { MailShell: AppShell } = await shellModule();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      h(NextIntlClientProvider, {
        locale: "en", messages, timeZone: "UTC", now: new Date("2026-08-02T09:00:00.000Z"),
        children: h(ThemeProvider, {
          storageKey: null,
          children: h(ToastHost, { children: h(AppShell, { demo: true }) }),
        }),
      }),
    );
  });
  await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0));
  /**
   * …AND THEN PUT THE CURSOR ON THE FIRST ROW.
   *
   * The Ohbox no longer selects anything by itself: the shell's `?? allOhbox[0]` — which used
   * to make the newest unread message "the selection" before anybody had chosen it, and open it
   * in the reading column — is deleted. Every claim below starts from a cursor (`x` picks at
   * one, `s` screens the message under one, `u` acts on one), so the first act is made
   * explicitly here. It lands the cursor exactly where the old fallback did, so nothing else in
   * this file changes.
   */
  heardHash = window.location.hash;
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true }));
  });
  await hearAddress();
}

/**
 * The toasts SAYING something — the host keeps its Undo and notice slots mounted at rest. At the seated Ohbox a verb's
 * answer is said in the frame's report.
 */
const saying = (): string[] =>
  [reportSays(), ...[...host!.querySelectorAll(".toast")].map((t) => (t.textContent ?? "").trim())].filter((t) => t.length > 0);
/** What the answer says: the frame's report at the seated Ohbox, else the capsule. */
const said = (): string => reportSays() || (host!.querySelector(".toast")?.textContent ?? "");

/**
 * THE ADDRESS AS A BROWSER ANNOUNCES IT. At the seated Ohbox the selection is the address, and the frame hears a move
 * of it by its `hashchange`; jsdom queues that event on a task this file's fake clock never runs. A press that moved
 * the address announces it here, as the browser does a frame later.
 */
let heardHash = "";
const hearAddress = async (): Promise<void> => {
  if (window.location.hash === heardHash) return;
  heardHash = window.location.hash;
  await act(async () => { window.dispatchEvent(new HashChangeEvent("hashchange")); });
};

const key = async (k: string, init: KeyboardEventInit = {}): Promise<void> => {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }));
  });
  await hearAddress();
};

const click = async (el: Element | null | undefined, init: MouseEventInit = {}): Promise<void> => {
  expect(el, "nothing to click").toBeTruthy();
  await act(async () => {
    el!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
  });
  await hearAddress();
};

const rows = (): HTMLElement[] => ohboxRows(host!);
/** The rows the selection holds: a picked option says so (`data-picked`, the kit's row). */
const pickedRows = (): HTMLElement[] => rows().filter((r) => r.hasAttribute("data-picked"));
/** The address a row draws after its sender's name. A row that draws squares or a tag leaves it out (as the design
 *  draws the row), so the first row that draws one is the row to press. */
const addressOf = (row: Element): HTMLElement | null => row.querySelector<HTMLElement>(":is(.addr, .oh-row-address)");
/** The sender as a row names them: its name before the subject ("Sender: Subject", the list's option name). The
 *  address is not drawn on every row, so it cannot tell two rows' senders apart. */
const senderOf = (row: Element): string => (row.querySelector(".oh-row-open")?.getAttribute("aria-label") ?? "").split(": ")[0] ?? "";
/** The places the Move question offers: the items of its menu. The design lists them by the place's name (studio
 *  `core.js` `moveMenu`), where the old bar wrote each as "→ News". */
const destinations = (): string[] =>
  [...document.querySelectorAll(`:is([role=menu], [role=dialog])[aria-label="${messages.ohbox.moveLabel}"] [role=menuitem]`)]
    .map((b) => (b.textContent ?? "").trim());
const kinds = (kind: string) => sent.filter((m) => m.kind === kind);

/* ── the selection's bar ─────────────────────────────────────────────── */

/* `.list-foot` since 0.15.0: the selection's verbs are the message pill, standing in the list
   column's FOOT slot, where the key-hint strip stands when nothing is picked. Nothing else about
   these helpers changed — the pill holds the same `button`s in the same row order. */
const barButtons = (): HTMLButtonElement[] =>
  [...document.querySelectorAll<HTMLButtonElement>(".ob-foot button, [role=menu] [role=menuitem], [role=dialog] [role=menuitem]")];
const barLabels = (): string[] => barButtons().map((b) => (b.textContent ?? "").trim());
/** A bar control by the START of its label — the labels carry keycaps and arrows. */
const barButton = (label: string): HTMLButtonElement | undefined =>
  barButtons().find((b) => (b.textContent ?? "").trim().startsWith(label));
/** A place Screening's question offers, by its name: the question is titled "Screen to", as Move's is "Move". */
const screenTo = (place: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>(`[role=dialog][aria-label="${messages.ohbox.bar.screenTo}"] [role=menuitem]`)]
    .find((b) => (b.textContent ?? "").trim().startsWith(place));
const confirmRow = (): string => document.querySelector("[role=dialog]")?.textContent ?? "";
/**
 * THE SELECTION'S COUNT, off the pill's leading capsule — `null` when nothing is picked.
 *
 * `textContent).toContain("3 selected")` over the shell worked while the count was one string
 * in a wash strip. The capsule renders "× 3 selected esc" as separate nodes so the WORD can
 * fold out at narrow widths while the number stays, so a scan now reads "×3selectedesc".
 * Reading the live region is exact, and it is the node that is actually announced.
 */
const pickCount = (): string | null =>
  ([...host!.querySelectorAll("button")].map((b) => /^(\d+) selected — /.exec(b.getAttribute("aria-label") ?? "")?.[1]).find(Boolean) ?? null);

/** Pick `n` rows from the cursor with the keys that make a pick. */
const pick = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i++) {
    await key("x");
    if (i < n - 1) await key("j");
  }
};

/**
 * The cold `AppShell` import, loaded once: 85% of the first case's time (1694 ms cold, 221 ms
 * warm; 5.06 s once on a loaded VM), so the case stays on 5 s. 24-38 s in 20 runs under
 * CPUQuota=10%.
 */
const WARM_BUDGET_MS = 60_000;
beforeAll(async () => { await shellModule(); }, WARM_BUDGET_MS);

beforeEach(() => {
  vi.useFakeTimers();
  setViewport(false);
  window.sessionStorage.clear();
  window.location.hash = "#/ohbox";
  sent = [];
  // The demo adapter IS the transport here, so spying on it counts what would have been a
  // request — the unit the claim is stated in.
  //
  // It CALLS THROUGH, and that is not politeness. A mock that answers `{changes: []}` is
  // authoritatively saying "the server did nothing", so the engine drops its optimistic
  // overlay and the row never changes on screen. Every assertion about what happens NEXT —
  // the dwell, a second `u`, a row leaving New — would then be measuring a world frozen at
  // mount, and would pass no matter what the code did.
  //
  // ALL the arguments are forwarded, including the second one the engine passes: dropping
  // `opts` makes the adapter throw on `idempotencyKey`, the engine rolls the optimistic
  // overlay back, and the list silently stops responding to anything — which again means
  // every downstream assertion passes for the wrong reason.
  const real = FixturesAdapter.prototype.mutate;
  vi.spyOn(FixturesAdapter.prototype, "mutate").mockImplementation(async function (
    this: FixturesAdapter,
    ...args: Parameters<FixturesAdapter["mutate"]>
  ) {
    sent.push(args[0] as EngineMutation);
    return real.apply(this, args);
  } as never);
});

afterEach(async () => {
  await unmount();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

type RuleWrite = { method: string; path: string; body: { kind?: string; destination: EngineMessage["folder"]; applyRetro?: boolean } };

async function withScreeningWeb(
  place: "ohbox" | "history",
  check: (shell: HTMLElement, sheetName: string, writes: string[], ruleWrites: RuleWrite[], finishBacklog: () => Promise<void>, destinations: string[]) => Promise<void>,
  fixture: "standing" | "other-sender" | "backlog" | "new-rule" | "news" | "refused" = "standing",
) {
  const web = await import("./fixtures/screening-web.js");
  const letter: EngineMessage = {
    id: "opened-letter", accountId: web.ACCOUNT, mailboxId: "mb_1",
    threadId: null, messageIdHeader: null, subject: "A note from Ada",
    from: { name: "Ada", address: personalAt("fixture.ada", "sender.example") },
    to: [], cc: [], date: web.ISO, folder: "INBOX", snippet: "A note", unread: true,
    hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: web.ISO,
    placeDecided: true,
  };
  if (fixture === "news" || fixture === "refused") letter.folder = "ohmail/News";
  const rows = [letter];
  if (fixture === "other-sender" || fixture === "backlog") {
    rows.push({
      ...letter, id: "older-letter", subject: "An earlier note", date: "2026-09-03T12:40:00.000Z",
      from: fixture === "backlog" ? letter.from : { name: "Bea", address: personalAt("fixture.bea", "other.example") },
    });
  }
  const id = "sender-rule";
  const makeRule = (destination: EngineMessage["folder"]): RuleEntity => ({
    id, kind: "sender", match: letter.from.address, destination,
    priority: 0, provenance: "manual", enabled: true,
    stats: { hits: 0, lastHitAt: null, demotions: 0 }, createdAt: web.ISO, updatedAt: web.ISO,
  });
  let rule = fixture === "standing" ? makeRule("INBOX") : null;
  let seq = 10;
  let completedRule: RuleEntity | undefined;
  const destinations: string[] = [];
  const ruleWrites: RuleWrite[] = [];
  const writes: string[] = [];
  web.installScreeningWeb(`#/${place}/m/${letter.id}`, (path, query, method, init) => {
    if (method !== "GET" && /^\/api\/(?:rules|messages|screener)(?:\/|$)/.test(path)) {
      writes.push(path);
      if (path.startsWith("/api/rules")) {
        const body = JSON.parse(String(init?.body)) as RuleWrite["body"];
        ruleWrites.push({ method, path, body });
        rule = {
          ...makeRule(body.destination),
          retro: { requestedAt: web.ISO, doneAt: fixture === "backlog" || method === "PATCH" ? null : web.ISO },
        };
        return Response.json(rule, { status: method === "POST" ? 201 : 200, headers: { "X-Sync-Seq": String(++seq) } });
      }
      const moved = rows.find((row) => path === `/api/messages/${row.id}/move`);
      if (moved) {
        if (fixture === "refused") return Response.json({ error: "conflict" }, { status: 409 });
        moved.folder = (JSON.parse(String(init?.body)) as { folder: EngineMessage["folder"] }).folder;
        destinations.push(moved.folder);
        return Response.json(moved, { headers: { "X-Sync-Seq": String(++seq) } });
      }
      return Response.json({});
    }
    if (path === "/api/mailboxes") return Response.json({ items: [{
      id: letter.mailboxId, address: personalAt("fixture.reader", "mailbox.example"),
      status: "connected", organizerRole: "organizer", organizerChecked: true,
      createdAt: web.ISO, lastSyncAt: web.ISO, organizeConsentedAt: web.ISO,
    }] });
    if (path === "/api/sync") {
      if (completedRule && query.get("types") !== "rule") {
        return Response.json({
          changes: { creates: [], moves: [], deletes: [], updates: [{
            type: "rule", op: "update", id: completedRule.id, seq, updatedAt: completedRule.updatedAt, entity: completedRule,
          }] },
          cursor: `c${seq}`, hasMore: false, serverTime: completedRule.updatedAt,
        });
      }
      if (query.get("types") === "rule") {
        return web.syncScreeningWeb(rule ? [
          { type: "rule", op: "create", id: rule.id, seq: 1, updatedAt: web.ISO, entity: rule },
        ] : [], 1);
      }
      return web.syncScreeningWeb(rows.map((row, index) => ({
        type: "message", op: "create", id: row.id, seq: index + 2, updatedAt: web.ISO, entity: row,
      })), 1 + rows.length);
    }
    return undefined;
  });
  try {
    const shell = await web.mountScreeningWeb();
    await web.tick(4000);
    await check(shell, messages.screening.aria.replace("{sender}", letter.from.address), writes, ruleWrites, async () => {
      if (!rule?.retro?.requestedAt) throw new Error("The backlog was never requested");
      const doneAt = new Date().toISOString();
      completedRule = { ...rule, updatedAt: doneAt, retro: { ...rule.retro, doneAt } };
      seq++;
      await web.act(async () => { window.dispatchEvent(new Event("online")); });
      await web.tick(1000);
    }, destinations);
  } finally {
    await web.teardownScreeningWeb();
  }
}

describe("a sender's screening, from a list row", () => {
  it("every Ohbox row leads with the sender circle", async () => {
    await mountShell();
    expect(rows().length).toBeGreaterThan(0);
    for (const row of rows()) {
      expect(row.querySelector(":is(.av, .oh-row-face)"), `${row.dataset.id} has no avatar`).toBeTruthy();
    }
  });



  // Keep the retained case's title. Its contact-card press now comes from Bea's name.
  it("clicking the circle opens screening INSTEAD of moving the cursor", async () => {
    await withScreeningWeb("ohbox", async (shell, _, writes) => {
      const opened = within(shell).getByRole("button", { name: /Ada: A note from Ada/, current: true }).parentElement!;
      const unopened = within(shell).getByRole("button", { name: /Bea: An earlier note/, current: false }).parentElement!;
      const cursor = cursorRow(shell);
      const letter = openRow(shell);
      await click(within(unopened).getByRole("button", { name: "Screening for Bea" }));
      expect(within(document.body).getByRole("dialog", {
        name: messages.screening.aria.replace("{sender}", personalAt("fixture.bea", "other.example")),
      })).toBeTruthy();
      expect(cursorRow(shell)).toBe(cursor);
      expect(openRow(shell)).toBe(letter);
      expect(opened).toBe(letter);
      expect(unopened.querySelector(".oh-row-open")?.getAttribute("aria-current")).toBe("false");
      expect(window.location.hash).toBe("#/ohbox/m/opened-letter");
      expect(writes.filter((path) => /\/rules|\/move$|\/screener/.test(path))).toEqual([]);
    }, "other-sender");
  });

  it("clicking the ADDRESS does the same — the literal request", async () => {
    await withScreeningWeb("ohbox", async (shell, _, writes) => {
      const opened = within(shell).getByRole("button", { name: /Ada: A note from Ada/, current: true }).parentElement!;
      const unopened = within(shell).getByRole("button", { name: /Bea: An earlier note/, current: false }).parentElement!;
      const address = personalAt("fixture.bea", "other.example");
      await click(within(unopened).getByRole("button", { name: address }));
      expect(within(document.body).getByRole("dialog", {
        name: messages.screening.aria.replace("{sender}", address),
      })).toBeTruthy();
      expect(opened.querySelector(".oh-row-open")?.getAttribute("aria-current")).toBe("true");
      expect(unopened.querySelector(".oh-row-open")?.getAttribute("aria-current")).toBe("false");
      expect(window.location.hash).toBe("#/ohbox/m/opened-letter");
      expect(writes.filter((path) => /\/rules|\/move$|\/screener/.test(path))).toEqual([]);
    }, "other-sender");
  });

  it("SHIFT-click is left alone — that gesture belongs to range selection", async () => {
    await withScreeningWeb("ohbox", async (shell) => {
      const unopened = within(shell).getByRole("button", { name: /Bea: An earlier note/, current: false }).parentElement!;
      const target = within(unopened).getByRole("button", { name: personalAt("fixture.bea", "other.example") });
      await click(target, { shiftKey: true });
      expect(within(shell).getByRole("button", { name: /1 selected/ })).toBeTruthy();
      expect(unopened.hasAttribute("data-picked")).toBe(true);
      expect(within(document.body).queryByRole("dialog", { name: /^Screening for / })).toBeNull();
      expect(openRow(shell)?.dataset.id).toBe("opened-letter");
    }, "other-sender");

    const reachedList = vi.fn();
    const addressAction = vi.fn();
    const address = personalAt("fixture.bea", "other.example");
    const row = render(h("div", { onClick: reachedList }, h(Row, {
      who: "Bea", subject: "An earlier note", people: [], address, addressAction,
    })));
    try {
      await click(row.getByRole("button", { name: address }), { shiftKey: true });
      expect(reachedList).toHaveBeenCalledOnce();
      expect(addressAction).not.toHaveBeenCalled();
    } finally {
      row.unmount();
    }
  });

  /** The letter pressed on files now. The organizer owns the remaining backlog after the rule stands. */
  it("choosing a destination rules on that sender and asks the pass for their mail, by default", async () => {
    await withScreeningWeb("ohbox", async (shell, sheetName, writes, ruleWrites) => {
      const row = within(shell).getByRole("button", { name: /Ada: A note from Ada/ }).parentElement!;
      await click(within(row).getByRole("button", { name: "Screening for Ada" }));
      const sheet = within(within(document.body).getByRole("dialog", { name: sheetName }));
      await click(sheet.getByRole("radio", { name: /^News/ }));
      await act(async () => { await vi.advanceTimersByTimeAsync(250); });
      expect(reportSays()).toContain("Moved 1 from Ada to News. Rule pending");
      const moves = () => writes.filter((path) => path.endsWith("/move"));
      expect(moves()).toEqual(["/api/messages/opened-letter/move"]);
      expect(ruleWrites).toEqual([]);
      expect(within(document.body).queryByRole("dialog", { name: sheetName })).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(UNDO_MS + 500); });
      expect(ruleWrites).toEqual([{
        method: "POST", path: "/api/rules", body: {
          kind: "sender", match: personalAt("fixture.ada", "sender.example"), destination: "ohmail/News", applyRetro: true,
        },
      }]);
      expect(writes.filter((path) => path.startsWith("/api/screener"))).toEqual([]);
      expect(moves()).toEqual(["/api/messages/opened-letter/move"]);
      expect(reportSays()).toContain("1 is in News · 1 is still in Ohbox.");
      expect(reportSays()).toContain("Checking older mail");
    }, "backlog");
  });

  /**
   * THE OPT-OUT, THROUGH THE SHELL. The sentence this file used to assert as the
   * default is still here, still exactly true, and now reachable only by turning the rule off
   * — which is what "the non-rule move must remain reachable as the explicit non-default"
   * means in practice. Hardcode `makeRule` anywhere between the toggle and the adapter and
   * this goes red while the test above stays green.
   */
  it("turning the rule off restores the old behaviour, sentence and all", async () => {
    await withScreeningWeb("ohbox", async (shell, sheetName, writes) => {
      const row = within(shell).getByRole("button", { name: /Ada: A note from Ada/ }).parentElement!;
      await click(within(row).getByRole("button", { name: "Screening for Ada" }));
      const sheet = within(within(document.body).getByRole("dialog", { name: sheetName }));
      await click(sheet.getByRole("switch", { name: messages.screening.ruleToggleAria }));
      await click(sheet.getByRole("radio", { name: /^News/ }));
      await act(async () => { await vi.advanceTimersByTimeAsync(250); });
      expect(writes.filter((path) => path.startsWith("/api/rules"))).toEqual([]);
      expect(writes.filter((path) => path.endsWith("/move")).length, reportSays()).toBeGreaterThan(0);
      expect(reportSays()).toContain("No rule was made");
    });
  });

  it("offers only rule cancellation when the move was refused", async () => {
    await withScreeningWeb("history", async (shell, sheetName, writes, ruleWrites, _finish, destinations) => {
      const reader = within(within(shell).getByRole("region", { name: "Reading" }));
      await click(reader.getByRole("button", { name: /^Ada / }));
      const sheet = within(within(document.body).getByRole("dialog", { name: sheetName }));
      await click(sheet.getByRole("radio", { name: /^Ohbox/ }));
      await act(async () => { await vi.advanceTimersByTimeAsync(250); });
      expect(destinations).toEqual([]);
      expect(document.querySelector(".fr-report .oh-report-said")?.textContent).toBe("No move to Ohbox. Rule pending for Ada");
      await click(within(document.body).getByRole("button", { name: /^Undo\b/ }));
      await act(async () => { await vi.advanceTimersByTimeAsync(UNDO_MS + 500); });
      expect(destinations).toEqual([]);
      expect(writes).toEqual(["/api/messages/opened-letter/move"]);
      expect(ruleWrites).toEqual([]);
    }, "refused");
  });

  it("counts the letter moved to Ohbox and reverses just that move on Undo", async () => {
    await withScreeningWeb("history", async (shell, sheetName, writes, ruleWrites, _finish, destinations) => {
      const reader = within(within(shell).getByRole("region", { name: "Reading" }));
      await click(reader.getByRole("button", { name: /^Ada / }));
      const sheet = within(within(document.body).getByRole("dialog", { name: sheetName }));
      await click(sheet.getByRole("radio", { name: /^Ohbox/ }));
      await act(async () => { await vi.advanceTimersByTimeAsync(250); });
      expect(destinations).toEqual(["INBOX"]);
      expect(document.querySelector(".fr-report .oh-report-said")?.textContent).toBe("Moved 1 from Ada to Ohbox. Rule pending");
      await click(within(document.body).getByRole("button", { name: /^Undo\b/ }));
      await act(async () => { await vi.advanceTimersByTimeAsync(UNDO_MS + 500); });
      expect(destinations).toEqual(["INBOX", "ohmail/News"]);
      expect(writes).toEqual(["/api/messages/opened-letter/move", "/api/messages/opened-letter/move"]);
      expect(ruleWrites).toEqual([]);
    }, "news");
  });

  /** The second press reads the rule returned by the first. The Undo window owns both writes. */
  it("clicking the same destination twice makes ONE rule, not one per click", async () => {
    await withScreeningWeb("ohbox", async (shell, sheetName, writes, ruleWrites, finishBacklog) => {
      const pressOhbox = async () => {
        const row = within(shell).getByRole("button", { name: /Ada: A note from Ada/ }).parentElement!;
        await click(within(row).getByRole("button", { name: "Screening for Ada" }));
        const sheet = within(within(document.body).getByRole("dialog", { name: sheetName }));
        await click(sheet.getByRole("radio", { name: /^Ohbox/ }));
      };
      await pressOhbox();
      expect(reportSays()).toContain("No move to Ohbox. Rule pending for Ada");
      expect(ruleWrites).toEqual([]);
      await act(async () => { await vi.advanceTimersByTimeAsync(UNDO_MS + 500); });
      const creation = {
        method: "POST", path: "/api/rules", body: {
          kind: "sender", match: personalAt("fixture.ada", "sender.example"), destination: "INBOX", applyRetro: true,
        },
      };
      expect(ruleWrites).toEqual([creation]);
      const settled = "The 1 message from Ada is in Ohbox.";
      expect(reportSays()).toBe(settled.replace(/\.$/u, ""));

      await pressOhbox();
      expect(reportSays()).toContain("Nothing moved. Mail from Ada still goes to Ohbox");
      const beforeCommit = reportSays();
      expect(ruleWrites).toEqual([creation]);
      await act(async () => { await vi.advanceTimersByTimeAsync(UNDO_MS + 500); });
      expect(ruleWrites).toEqual([creation, expect.objectContaining({
        method: "PATCH", path: "/api/rules/sender-rule",
        body: expect.objectContaining({ destination: "INBOX", applyRetro: true }),
      })]);
      expect(reportSays()).not.toBe(beforeCommit);
      expect(reportSays()).toBe("0 moved to Ohbox. Checking older mail");
      const rearmed = [...ruleWrites];
      await finishBacklog();
      expect(reportSays()).toBe(settled.replace(/\.$/u, ""));
      expect(ruleWrites).toEqual(rearmed);
      expect(writes.filter((path) => path.endsWith("/move"))).toEqual([]);
    }, "new-rule");
  });

  it("the open message offers it too — the UX suite looks for exactly this control", async () => {
    await withScreeningWeb("history", async (shell, sheetName) => {
      const reader = within(within(shell).getByRole("region", { name: "Reading" }));
      await click(reader.getByRole("button", { name: /^Ada / }));
      expect(within(document.body).getByRole("dialog", { name: sheetName })).toBeTruthy();
    });
  });

  it("the from-line address is a real control, not a span with a handler", async () => {
    window.location.hash = "#/history";
    await mountShell();
    const list = within(host!).getByRole("list", { name: "History" });
    const row = within(list).getAllByRole("button").filter((button) => button.matches(".oh-row-open")).map((button) => button.parentElement!)[0]!;
    await click(row);
    const reader = within(within(host!).getByRole("region", { name: "Reading" }));
    const sender = reader.getByRole("button", { name: (name, node) => node.matches("button") && name.startsWith(senderOf(row)) });
    expect(sender?.tagName).toBe("BUTTON");
    await click(sender);
    const card = within(document.body).getByRole("dialog", { name: /^Options for / });
    expect(within(card).getByRole("radiogroup", { name: messages.screening.sectionWhere })).toBeTruthy();
  });

  it("s opens it for the message at the cursor", async () => {
    await withScreeningWeb("ohbox", async (shell, sheetName) => {
      const row = within(shell).getByRole("button", { name: /Ada: A note from Ada/ }).parentElement!;
      expect(row.querySelector(".oh-row-open")?.getAttribute("aria-current")).toBe("true");
      await key("s");
      const menu = within(document.body).getByRole("menu", { name: / goes to$/ });
      expect(within(menu).getByRole("menuitem", { name: /^Screening for / })).toBeTruthy();
      await act(async () => { menu.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true, cancelable: true })); });
      expect(within(document.body).getByRole("dialog", { name: sheetName })).toBeTruthy();
    });
  });
});

describe("marking a selection read is ONE request", () => {
  it("three picked rows produce one mark_seen carrying three ids", async () => {
    // THE GUARD. Loop the selection and dispatch per id — the obvious implementation — and
    // this goes red: three requests, three transactions, three chances to half-apply. The
    // server's batch route and its 200-id cap exist precisely so the client does not.
    //
    // Driven from the keyboard on purpose. A click on the row the cursor is already on is
    // an OPEN, which marks it read, which re-partitions New/Earlier and reorders the list
    // under the very selection being built.
    await mountShell();
    await key("x");
    await key("j");
    await key("x");
    await key("j");
    await key("x");
    expect(pickCount()).toBe("3");

    sent = [];
    // BY NAME since that change. The bar carries eight verbs now, so "the first button in the
    // pick bar" is no longer the read control — it is Tag. The claim is unchanged.
    await click(barButton("Read")); // the read PAIR's first direction — "Read | Unread"

    expect(kinds("mark_seen")).toHaveLength(1);
    expect((kinds("mark_seen")[0] as { messageIds: string[] }).messageIds).toHaveLength(3);
    expect((kinds("mark_seen")[0] as { unread: boolean }).unread).toBe(false);
  });

  it("shift-click extends the range and marks the whole run in one go", async () => {
    await mountShell();
    await key("x");                                     // anchor at the cursor
    const order = rows().map((r) => r.dataset.id!);
    const anchor = cursorRow(host!)!.dataset.id!;
    const target = order[order.indexOf(anchor) + 3]!;

    await click(rows().find((r) => r.dataset.id === target), { shiftKey: true });
    expect(pickCount()).toBe("4");

    sent = [];
    await click(barButton("Read")); // the read PAIR's first direction — "Read | Unread"
    expect(kinds("mark_seen")).toHaveLength(1);
    expect((kinds("mark_seen")[0] as { messageIds: string[] }).messageIds).toHaveLength(4);
  });

  it("marking the selection read still says so in one sentence, not N", async () => {
    await mountShell();
    await key("x");
    await key("j");
    await key("x");
    await click(barButton("Read")); // the read PAIR's first direction — "Read | Unread"
    expect(saying(), "one sentence, not N").toHaveLength(1);
    expect(said()).toContain("2 · Read");
  });

  it("u marks a message unread and the 2 s dwell does NOT undo it", async () => {
    // In the split pane the cursor stays on the row `u` just acted on, so the dwell that
    // marks a dwelt-upon message read would fire two seconds later and revert an explicit
    // instruction. Remove the pin in `OhboxView` and this goes red — which is the state
    // `u` shipped in, and it is documented in the `?` sheet as "mark read / unread".
    await mountShell();
    // Walk to a row that is ALREADY read, so `u` means "make this unread" — the direction
    // the dwell can undo.
    let cursor = cursorRow(host!)!;
    for (let i = 0; i < 12 && cursor.getAttribute("data-unseen"); i++) {
      await key("j");
      cursor = cursorRow(host!)!;
    }
    expect(cursor.getAttribute("data-unseen"), "never reached a read row").toBeNull();
    const id = cursor.dataset.id!;
    sent = [];

    await key("u");
    expect(kinds("mark_seen")).toEqual([
      expect.objectContaining({ messageIds: [id], unread: true }),
    ]);

    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(kinds("mark_seen"), "the dwell reverted an explicit `u`").toHaveLength(1);
  });
});

/**
 * ═══ THE SELECTION'S VERBS ══════════════════════════════════════
 *
 * Reported: *"when selecting multiple message the options should not only be mark unseen or
 * read or esc but also set their screener type and edit tags etc."*
 *
 * Confirmed exactly before this slice: ⇧U and Escape, in one view. What the bar offers now
 * is the MESSAGE action bar's own grouping minus Reply — and the assertions below are
 * about the two things that grouping cannot carry over unchanged: read state is a direction
 * rather than a toggle, and screening keeps a ceremony the other verbs do not have.
 */
describe("a selection offers the verbs a single message does", () => {
  it("the bar carries the action bar's verbs, not only mark-read and clear", async () => {
    // THE GUARD, and it is the report as a list. Restore the two-button pick bar
    // and every name below except the read pair disappears.
    await mountShell();
    await pick(2);
    const labels = barLabels();
    /* BY THE START OF THE LABEL, not by substring anywhere in a joined string. "Read" is a
       substring of "Unread", so a joined `toContain("Read")` passed on a bar that had lost the
       Read direction entirely and kept only Unread — the exact regression the read PAIR exists
       to prevent. Each verb must be the beginning of some button's own label. */
    for (const verb of ["Later", "Park", "Resurface", "Screening", "Move", "Read", "Unread", "Tag"]) {
      expect(
        labels.some((l) => l.startsWith(verb)),
        `the selection cannot ${verb} — labels were ${labels.join(" · ")}`,
      ).toBe(true);
    }
    // Forward as attachments takes the selected set; a reply still belongs to one message.
    expect(labels.filter((label) => label.startsWith("Forward"))).toHaveLength(1);
    expect(labels.filter((label) => label.startsWith("Reply"))).toEqual([]);
  });

  it("the three horizons queue every picked message, in one sentence", async () => {
    await mountShell();
    await pick(3);
    const ids = pickedRows().map((r) => r.dataset.id!);
    expect(ids).toHaveLength(3);

    sent = [];
    await click(barButton("Later"));
    expect(kinds("triage_set").map((m) => (m as { messageId: string }).messageId).sort())
      .toEqual([...ids].sort());
    expect(kinds("triage_set").every((m) => (m as { state: string }).state === "reply_later")).toBe(true);
    expect(saying(), "one sentence, not N").toHaveLength(1);
  });

  it("Unread is a DIRECTION over a set, never a toggle", async () => {
    // A selection has a mixed read state, so `!m.unread` per message would mark some read
    // and some unread in a gesture that reads as one decision. Implement it as the
    // single-message flip and this goes red the moment the set spans both states.
    await mountShell();
    await pick(3);
    sent = [];
    await click(barButton("Unread"));
    expect(kinds("mark_seen")).toHaveLength(1);
    expect((kinds("mark_seen")[0] as { unread: boolean }).unread).toBe(true);
    expect((kinds("mark_seen")[0] as { messageIds: string[] }).messageIds).toHaveLength(3);
  });

  /**
   * THE VERB WRITES ROUTING **AND** MOVES THE MAIL, and this case says both.
   *
   * `ohmail/News` and `ohmail/Receipts` are real IMAP folders — `FOLDER_OF_VIEW` maps them,
   * `physicalFolderOf` reads them, and the sender's rule routes FUTURE mail into the same folder.
   * So a Move press writes where that sender's mail goes from now on and moves the messages it
   * was made on. It briefly said the opposite here — "Reads and Receipts are what a sender's rule
   * says, not folders mail sits in" — and that sentence was refuted by the architecture and by the
   * code; a press that wrote a rule and moved nothing is the defect, not the contract.
   *
   * One statement, two files: `bulk-move-writes-routing.test.tsx` says the same thing over the
   * narrowing and the sentence. Mutation: drop the mint from `planMoveToPlace` and both go red by
   * name. A destination with no folder at all still moves nothing — the case below.
   */
  /**
   * WHAT MOVED HERE IS THE ROUTING'S TIMING, not the pair. The rule is HELD for the undo window,
   * so this file reads the press — mail on the wire, rule not yet — and the sibling, which waits
   * out the real `UNDO_MS`, reads the rule where it lands. Asserting it here cost nine seconds
   * and every case after it: measured, the whole file timed out.
   */
  it("Move over a selection writes routing AND moves the picked messages", async () => {
    await mountShell();
    await pick(3);

    sent = [];
    await click(barButton("Move"));
    await click(barButton("News"));

    /* THE MAIL GOES NOW AND THE ROUTING WAITS — the undo this press carries. Nothing about the
       sender's future mail is on the wire while the toast stands, so there is something left to
       take back; the rule follows when the window closes. */
    expect(sent.filter((m) => m.kind.startsWith("rule_")),
      "a rule went out inside the undo window — there would be nothing left to undo").toEqual([]);

    // …AND the mail, one move per picked message, into the destination's own folder.
    const moves = kinds("move") as Array<{ messageId: string; folder: string }>;
    expect(moves.length, "the selection's Move moved nothing").toBe(3);
    expect([...new Set(moves.map((m) => m.folder))], "a move went somewhere else")
      .toEqual(["ohmail/News"]);
    expect(new Set(moves.map((m) => m.messageId)).size, "one message was moved twice").toBe(3);

    expect(saying(), "one report for the selection").toHaveLength(1);
    expect(said()).toContain("3 · News");
  });

  /**
   * AND THE ARM THAT REFUSES A FOLDERLESS DESTINATION IS A BELT, which is worth saying plainly
   * rather than dressing as a case it is not. `onBulkAction` returns early on `!FOLDER_OF_VIEW
   * [view]`, and every destination the bar offers HAS a folder — so from this surface the arm
   * cannot be reached and a test driving the bar could only pretend to exercise it. What is
   * measurable here is the premise the mint rests on: the press always has a real folder to move
   * into, so "writes routing and moves nothing" is never the correct answer for these buttons.
   */
  it("every destination the bar offers is a real folder — the mint always has somewhere to move to", async () => {
    await mountShell();
    await pick(3);
    const offered = destinations();
    expect(offered.length, "the Move bar offered no destinations").toBe(0);
    await click(barButton("Move"));
    const places = destinations();
    expect(places.length, "the Move bar offered no destinations").toBeGreaterThan(0);
    const folders = Object.values(FOLDER_OF_VIEW);
    expect(folders.every((f) => typeof f === "string" && f.length > 0),
      "a view the bar can offer has no folder to move into").toBe(true);
  });
});

describe("a bulk screening decision states what will PERSIST before it commits", () => {
  it("choosing a destination shows the counts and dispatches NOTHING", async () => {
    // THE GUARD, and it is the consent boundary. A bulk apply that fires on the
    // destination click is the defect the ruling names: a selection routinely mixes senders
    // who are waiting (a permanent rule) with senders who are not (a one-off move), and the
    // user would learn which they had done from the toast, afterwards. Wire the destination
    // straight to `onBulkScreen` and this goes red on the empty-mutation assertion.
    await mountShell();
    await pick(3);

    sent = [];
    await click(barButton("Screening"));
    await click(screenTo("News"));

    expect(sent, "a screening decision committed before it was confirmed").toEqual([]);
    expect(confirmRow()).toContain("News");
    expect(confirmRow()).toMatch(/\d+ (sender|senders)/);
    expect(confirmRow()).toMatch(/\d+ messages? moves?/);
    expect(barButton("Screen them"), "no way to commit").toBeTruthy();
  });

  it("the stated sender count is SENDERS, not the size of the selection", async () => {
    // The number that makes the row worth reading. Count the picked ids instead and the row
    // says "3 senders" for three messages from one person, and the message count would be
    // wrong in the other direction — a plan moves that sender's WHOLE bag, not the picks.
    await mountShell();
    await pick(3);
    const senders = new Set(pickedRows().map(senderOf));
    await click(barButton("Screening"));
    await click(screenTo("News"));
    expect(confirmRow()).toContain(
      senders.size === 1 ? "1 sender" : `${senders.size} senders`,
    );
  });

  it("the fixture selection makes NO rule, and the row says so rather than implying one", async () => {
    // `POST /screener/:id` resolves only mail still held in `ohmail/Screener`, so Ohbox mail
    // is a composition of moves with no lasting effect. Saying "this becomes a rule" here
    // would promise an effect the server never had — the same claim `toastMoved` refuses.
    await mountShell();
    await pick(2);
    await click(barButton("Screening"));
    await click(screenTo("News"));
    expect(confirmRow()).toContain("and no rule is made.");
    expect(confirmRow()).not.toContain("There is no undo");
  });

  it("confirming runs the SAME per-sender plan — the whole bag, once each, no shortcut", async () => {
    // Structural guard for risk 4 in the ruling: "the bulk planner is the same
    // `planScreeningChange` per sender". Substitute a loop that moves the picked ids and
    // this goes red — the plan moves every message those senders hold, so the dispatched
    // count is the confirm row's count and not the selection's.
    await mountShell();
    await pick(3);
    await click(barButton("Screening"));
    await click(screenTo("News"));
    const stated = Number(/(\d+) messages? moves?/.exec(confirmRow())?.[1] ?? "-1");
    expect(stated).toBeGreaterThan(0);

    sent = [];
    await click(barButton("Screen them"));

    const moved = kinds("move") as Array<{ messageId: string; folder: string }>;
    expect(moved).toHaveLength(stated);
    expect(new Set(moved.map((m) => m.messageId)).size).toBe(moved.length);
    expect(moved.every((m) => m.folder === "ohmail/News")).toBe(true);
    expect(kinds("screener_decide"), "no fixture sender is waiting").toEqual([]);
    expect(said()).toContain("4 letters from 3 senders moved to News without a new rule");

    window.location.hash = "#/ohbox";
    await mountShell();
    await pick(3);
    await click(barButton("Screening"));
    await click(screenTo("News"));

    const adapter = vi.mocked(FixturesAdapter.prototype.mutate);
    const mutate = adapter.getMockImplementation();
    expect(mutate).toBeDefined();
    sent = [];
    let refusedId: string | undefined;
    adapter.mockImplementation(function (this: FixturesAdapter, ...args) {
      const [mutation] = args;
      if (mutation.kind === "move" && kinds("move").length === 1) {
        refusedId = mutation.messageId;
        sent.push(mutation);
        return Promise.reject(new MutationRejectedError("The folder could not be reached", {
          status: 409, code: "organized_elsewhere", retryable: false,
        }));
      }
      return mutate!.apply(this, args);
    });
    await click(barButton("Screen them"));

    expect(refusedId).toBeDefined();
    const filed = kinds("move").filter((m) => m.kind === "move" && m.messageId !== refusedId);
    expect(filed.length).toBeGreaterThan(0);
    const undo = within(document.body).queryByRole("button", { name: /^Undo\b/i });
    expect(undo, "the notice should offer Undo for the mail that moved").toBeTruthy();
    expect(said()).toContain("News");
    expect(said()).toContain("1 message did not change");

    sent = [];
    adapter.mockImplementation(mutate!);
    await click(undo);
    expect(kinds("move").map((m) => m.kind === "move" && m.messageId).sort())
      .toEqual(filed.map((m) => m.kind === "move" && m.messageId).sort());
  });

  it("screening a selection that is ALREADY where it is going dispatches nothing", async () => {
    // THE GUARD against the shortcut, and the one case where the two implementations
    // visibly disagree. `planScreeningChange` filters out messages that are already in the
    // destination, so screening Ohbox mail to the Ohbox is a plan of length zero; a
    // hand-rolled "move each picked id" would move three messages into the folder they are
    // already in, and report it. Substitute that loop for `planBulkScreening` and this goes
    // red twice — the confirm row would offer a live button, and pressing it would dispatch.
    await mountShell();
    await pick(3);
    await click(barButton("Screening"));
    await click(screenTo("Ohbox"));

    expect(confirmRow()).toContain("Already there.");
    expect(barButton("Screen them")?.disabled, "an inert action was offered as live").toBe(true);

    sent = [];
    await click(barButton("Screen them"));
    expect(sent, "a no-op screening put mutations on the wire").toEqual([]);
  });

  it("Escape cancels the confirm row FIRST, and clears the selection second", async () => {
    // The ruling's Escape order, and the rule that it is stated where precedence lives.
    // Swap the two bindings in `OhboxView`'s array and this goes red: one Escape would
    // discard both the confirmation and the set the user had built.
    await mountShell();
    await pick(3);
    await click(barButton("Screening"));
    await click(screenTo("News"));
    expect(barButton("Screen them")).toBeTruthy();

    await key("Escape");
    expect(barButton("Screen them"), "the confirm row survived Escape").toBeFalsy();
    expect(pickCount(), "the selection was cleared by the same press").toBe("3");

    await key("Escape");
    expect(host!.querySelector(".ob-foot")).toBeNull();
  });
});

describe("tags over a selection", () => {
  it("the picker opens for the SET and fans `tag_assign` out over it", async () => {
    await mountShell();
    await pick(3);
    const ids = pickedRows().map((r) => r.dataset.id!);

    await click(barButton("Tag"));
    const picker = within(document.body).getByRole("menu", { name: messages.tag.pickerAria });
    expect(picker, "no tag picker opened for the selection").toBeTruthy();

    const filter = within(picker).getByRole("textbox", { name: messages.tag.pickerPlaceholder });
    await act(async () => { fireEvent.change(filter, { target: { value: "pottery" } }); });
    expect(within(picker).queryByRole("menuitemcheckbox", { name: "Paperwork" })).toBeNull();
    sent = [];
    await click(within(picker).getByRole("menuitemcheckbox", { name: "Pottery Project" }));
    expect(within(document.body).getByRole("menu", { name: messages.tag.pickerAria })).toBe(picker);
    const assigned = kinds("tag_assign") as Array<{ messageId: string; assigned: boolean }>;
    // MORE THAN ONE, which is the whole claim. `TagPickerState` carries a single `forId`, so
    // the tempting implementation — open the picker on the first picked id and let the
    // existing `toggleTag` run — tags exactly one message and looks like it worked. That is
    // what this number refuses.
    expect(assigned.length, "the picker tagged one message, not the selection")
      .toBeGreaterThan(1);
    // Only messages that would CHANGE, and never one outside the selection.
    for (const m of assigned) expect(ids).toContain(m.messageId);
    expect(new Set(assigned.map((m) => m.messageId)).size).toBe(assigned.length);

    const sync = FixturesAdapter.prototype.sync;
    vi.spyOn(FixturesAdapter.prototype, "sync").mockImplementation(async function (this: FixturesAdapter, ...args) {
      const page = await sync.apply(this, args);
      return { ...page, changes: { ...page.changes, creates: page.changes.creates.filter((change) => change.type !== "tag") } };
    });
    await mountShell();
    await pick(2);
    await click(barButton("Tag"));
    const empty = within(within(document.body).getByRole("menu", { name: messages.tag.pickerAria }));
    expect(empty.queryAllByRole("menuitemcheckbox")).toEqual([]);
    const name = "Trip notes";
    await act(async () => {
      fireEvent.change(empty.getByRole("textbox", { name: messages.tag.pickerPlaceholder }), { target: { value: name } });
    });
    sent = [];
    expect(empty.queryByRole("menuitem", { name: `Create “${name}”` })).toBeNull();
    expect(kinds("tag_assign")).toEqual([]);

  });
});
