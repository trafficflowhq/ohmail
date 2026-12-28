/** @vitest-environment jsdom */
import type { EngineMessage, Folder } from "@ohmail/wire";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { ContactCard } from "@ohmail/ui/mail";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { MemoryMirrorStore, type SyncChange } from "@ohmail/client-engine";
import en from "../messages/en.json";
import de from "../messages/de.json";
import { SenderMenu } from "../app/components/sender-menu/SenderMenu";
import { senderScreening, type ScreeningPlace } from "@ohmail/app-logic/press/sender-screening";

/**
 * The card's spoken description of a spread sender counts PLACES, not messages:
 * nine messages in four places say "Now in 4 places" in both the title and the
 * aria-description. The split sentence keeps the message count.
 */
const ADDR = "letters@vendor.example";
const NOW = "2026-10-02T21:00:00.000Z";
let seq = 0;

function msg(id: string, folder: Folder, date: string): EngineMessage {
  return {
    id, accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null, subject: `Issue ${id}`,
    from: { name: null, address: ADDR }, to: [], cc: [], date, folder, snippet: "", unread: false,
    hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: NOW,
  };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; });

async function render(locale: "en" | "de", places: ReadonlyArray<{ place: ScreeningPlace; count: number }>) {
  const one = msg("in-0", "INBOX", NOW);
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges([
    { type: "message", op: "create", id: one.id, seq: ++seq, updatedAt: NOW, entity: one },
  ] as SyncChange[]);
  const base = senderScreening(store, "in-0", undefined, undefined)!;
  // Spread the sender scope over one with no current place and the given places.
  const sender = {
    ...base,
    scopes: {
      ...base.scopes,
      sender: { ...base.scopes.sender, current: null, places: places.map((p) => ({ ...p })) },
    },
  };
  // Tear the first render down: a stale card must not answer the query.
  act(() => root?.unmount());
  host?.remove();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(React.createElement(NextIntlClientProvider, {
      locale, messages: locale === "de" ? de : en,
      children: React.createElement(SenderMenu, {
        state: { messageId: "in-0", x: 0, y: 0 } as never, sender,
        renderCard: (card) => React.createElement(ContactCard, card),
        onChoose: () => undefined, onOpenDetail: () => undefined, onClose: () => undefined,
        stayedFor: vi.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, "filed-elsewhere" as const]))),
        onMoveToo: vi.fn(),
      }),
    }));
  });
  await act(async () => { await Promise.resolve(); });
  const line = document.querySelector(".oh-contactcard-line")!;
  // The words for a screen reader stand beside the line, and only where they say more than it does.
  return { title: line.getAttribute("title")!, description: (line.parentElement!.querySelector(".oh-vh") ?? line).textContent! };
}

describe("a spread sender's description counts places, not messages", () => {
  it("nine messages in four places say four in the title and the description, en and de", async () => {
    const places = [
      { place: "ohbox" as const, count: 5 },
      { place: "reads" as const, count: 2 },
      { place: "receipts" as const, count: 1 },
      { place: "history" as const, count: 1 },
    ];
    const enr = await render("en", places);
    expect(enr.title).toBe("Now in 4 places");
    expect(enr.description).toBe("Now in 4 places");
    const der = await render("de", places);
    expect(der.description).toBe("Jetzt an 4 Orten");
  });

  it("the split sentence keeps the message count with both places in order", async () => {
    const r = await render("en", [
      { place: "ohbox" as const, count: 5 },
      { place: "history" as const, count: 1 },
    ]);
    expect(r.description.startsWith("6 messages — ")).toBe(true);
    expect(r.description.indexOf("Ohbox 5")).toBeLessThan(r.description.indexOf("History 1"));
  });
});