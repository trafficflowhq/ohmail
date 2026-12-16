/** @vitest-environment jsdom */
import type { EngineMessage, SyncResponse } from "@ohmail/wire";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { TextProvider } from "@ohmail/app/text";
import { COMMIT_MS } from "@ohmail/app-logic/screener/screener-state";
import en from "../messages/en.json";
import de from "../messages/de.json";
import {
  ACCOUNT, ISO, act, installConfirmEnv, mountCloudShell, refresh204, rememberOwner,
  scriptRefresh, scriptSession, scriptSync, sessionFull, teardownConfirmEnv, tick, warmCloudShell,
} from "./fixtures/cloud-confirm-shell";

/**
 * ONE ROW PER CONVERSATION (owner, 7 Dec 2026). Three people answered "Cosmiq Universe" and waited as
 * three Screener rows. Waiting people answering one conversation are one row now: the participants,
 * the subject, the newest letter. One decision on it is one decision per participant, each over their
 * own letters of the conversation alone (a participant's other mail stays where it waits), and the row
 * can be split to decide one person alone. Through the shipped Cloud shell, by role and name.
 */
type Change = SyncResponse["changes"]["creates"][number];

const DIANA = "diana@achermann.example";
const MARTINA = "martina@franck.example";
const GERRIT = "gerrit@achermann.example";
const KAI = "kai@elsewhere.example";

function held(id: string, from: string, name: string, hour: number, threadId: string, subject: string): EngineMessage {
  return {
    id, accountId: ACCOUNT, mailboxId: "mb_1", threadId, messageIdHeader: null,
    subject, from: { name, address: from }, to: [], cc: [],
    date: `${ISO.slice(0, 10)}T${String(hour).padStart(2, "0")}:00:00.000Z`,
    folder: "ohmail/Screener", snippet: `snippet ${id}`, unread: true,
    hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: ISO,
  };
}

const MAIL = [
  // Gerrit's newest letter belongs to another conversation: it keeps a row of its own.
  held("g0", GERRIT, "Gerrit", 11, "t-lunch", "Lunch"),
  held("d1", DIANA, "Diana", 8, "t-cosmiq", "Re: Cosmiq Universe"),
  held("m1", MARTINA, "Martina", 9, "t-cosmiq", "Re: Cosmiq Universe"),
  held("g1", GERRIT, "Gerrit", 10, "t-cosmiq", "Re: Cosmiq Universe"),
  held("k1", KAI, "Kai", 6, "t-kai", "Hello"),
];

let host: HTMLElement | null = null;
let mounted = false;
let writes: { path: string; body: Record<string, unknown> }[] = [];

beforeAll(warmCloudShell);
afterEach(async () => {
  if (mounted) await teardownConfirmEnv();
  mounted = false;
  host = null;
  window.localStorage.clear();
});

async function click(button: HTMLElement): Promise<void> {
  await act(async () => { button.click(); });
  await tick(50);
}

async function mount(locale: "en" | "de" = "en"): Promise<void> {
  installConfirmEnv();
  mounted = true;
  window.localStorage.clear();
  writes = [];
  rememberOwner();
  scriptRefresh(refresh204);
  scriptSession(sessionFull);
  Element.prototype.animate ??= (() => ({ cancel() {}, finished: Promise.resolve() })) as unknown as Element["animate"];
  const creates: Change[] = MAIL.map((entity, index): Change => ({
    type: "message", op: "create", id: entity.id, seq: index + 1, updatedAt: ISO, entity,
  }));
  scriptSync(() => Response.json({
    changes: { creates, updates: [], moves: [], deletes: [] },
    cursor: String(creates.length), hasMore: false, serverTime: ISO,
  } satisfies SyncResponse));
  const fixture = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const { pathname: path } = new URL(String(input), window.location.origin);
    const method = init?.method ?? "GET";
    if (method === "GET" && path === "/api/mailboxes") {
      return Response.json({ items: [{
        id: "mb_1", address: ["mailbox", "example.invalid"].join("@"), status: "connected",
        organizerRole: "organizer", initialImportCompletedAt: ISO, organizeConsentedAt: ISO,
        lastSyncAt: ISO, createdAt: ISO,
      }] }, { headers: { "X-Ohmail-Account": ACCOUNT } });
    }
    if (method === "GET" && path.endsWith("/body")) return new Response(null, { status: 503 });
    if (method !== "GET" && /^\/api\/(rules|messages|screener)(?:\/|$)/.test(path)) {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      writes.push({ path, body });
      return Response.json({ messageId: path.split("/").at(-1), appliedFolder: body?.dest, createdRuleId: null },
        { headers: { "X-Ohmail-Account": ACCOUNT } });
    }
    return fixture(input, init);
  };
  const catalogue = locale === "en" ? en : de;
  window.location.hash = "#/screener";
  host = await mountCloudShell((shell) => React.createElement(NextIntlClientProvider, {
    locale, messages: catalogue, timeZone: "UTC", now: new Date(ISO),
    children: React.createElement(TextProvider, { locale, messages: catalogue, timeZone: "UTC", children: shell }),
  }));
  await tick(3000);
}

const screen = () => within(host!);
const options = () => screen().getAllByRole("button").filter((button) => button.matches(".oh-row-open")).map((button) => button.parentElement!);
const conversationRow = () => options().find((o) => /Gerrit, Martina, Diana/.test(o.querySelector(".oh-row-open")?.getAttribute("aria-label") ?? o.textContent ?? ""));
const reading = () => within(screen().getByRole("region", { name: /^(Reading|Lesen)$/ }));

describe("waiting people answering one conversation", () => {
  it("are one row naming them, beside the rows of everyone else", async () => {
    await mount();
    const row = await vi.waitFor(() => {
      const found = conversationRow();
      expect(found, "the conversation has one row").toBeTruthy();
      return found!;
    });
    expect(row.textContent).toContain("Re: Cosmiq Universe");
    expect(row.textContent).toContain("There are 3 people waiting in this conversation.");
    // Kai and Gerrit's other letter's sender are not in it; Diana and Martina have no rows of their own.
    const names = options().map((o) => o.textContent ?? "");
    expect(names.filter((t) => t.includes("Martina"))).toHaveLength(1);
    expect(names.some((t) => t.includes("Kai"))).toBe(true);
    // Gerrit's other letter is not hidden by the conversation: it stays on a row of its own.
    expect(names.filter((t) => t.includes("Lunch"))).toHaveLength(1);
  });

  it("the row of a member's other mail files only that mail", async () => {
    await mount();
    const lunch = await vi.waitFor(() => options().find((o) => (o.textContent ?? "").includes("Lunch"))!);
    await click(lunch);
    const panel = screen().getByRole("toolbar", { name: en.screener.place.panel });
    await click(within(panel).getByRole("button", { name: /^Ohbox/ }));
    await tick(COMMIT_MS + 1500);
    const decided = writes.filter((w) => w.path.startsWith("/api/screener/"));
    expect(decided.map((w) => [w.path, w.body.decision, w.body.scope, w.body.confirmedIds])).toEqual([
      ["/api/screener/g0", "yes", "confirmed_sender", ["g0"]],
    ]);
  });

  it("one decision files each participant's letters of the conversation, one decision per person", async () => {
    await mount();
    await click(await vi.waitFor(() => conversationRow()!));
    expect(reading().getByText(/Gerrit, Martina, Diana are waiting in one conversation/)).toBeTruthy();
    const panel = screen().getByRole("toolbar", { name: en.screener.place.panel });
    await click(within(panel).getByRole("button", { name: /^Screen out/ }));
    await tick(1000);
    expect(within(document.body).getAllByRole("button", { name: "Undo" })).toHaveLength(1);
    expect(writes).toEqual([]);
    await tick(COMMIT_MS + 1500);
    const decided = writes.filter((w) => w.path.startsWith("/api/screener/"));
    expect(decided.map((w) => [w.path, w.body.decision, w.body.scope, w.body.confirmedIds]).sort()).toEqual([
      ["/api/screener/d1", "no", "confirmed_sender", ["d1"]],
      ["/api/screener/g1", "no", "confirmed_sender", ["g1"]],
      ["/api/screener/m1", "no", "confirmed_sender", ["m1"]],
    ]);
  });

  it("one Undo takes back every participant's decision before anything is sent", async () => {
    await mount();
    await click(await vi.waitFor(() => conversationRow()!));
    const panel = screen().getByRole("toolbar", { name: en.screener.place.panel });
    await click(within(panel).getByRole("button", { name: /^Screen out/ }));
    await tick(1000);
    await click(within(document.body).getByRole("button", { name: "Undo" }));
    await tick(COMMIT_MS + 1500);
    expect(writes).toEqual([]);
    expect(conversationRow()).toBeTruthy();
  });

  it("splits into each participant's own row, in German too", async () => {
    await mount("de");
    await click(await vi.waitFor(() => conversationRow()!));
    await click(reading().getByRole("button", { name: de.screener.conversationSplit }));
    const names = options().map((o) => o.textContent ?? "");
    for (const who of ["Diana", "Martina"]) expect(names.filter((t) => t.includes(who)), who).toHaveLength(1);
    expect(conversationRow()).toBeUndefined();
  });
});
