/** @vitest-environment jsdom */
import type { EngineMessage, RuleEntity as RuleDTO } from "@ohmail/wire";
import { afterEach, describe, expect, it } from "vitest";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { MemoryMirrorStore, type SyncChange } from "@ohmail/client-engine";
import type { ContactCardProps } from "@ohmail/ui/mail";
import en from "../messages/en.json";
import de from "../messages/de.json";
import { SenderMenu } from "../app/components/sender-menu/SenderMenu";
import { senderScreening } from "@ohmail/app-logic/press/sender-screening";

const ADDR = "letters@vendor.example";
const NOW = "2026-10-02T21:00:00.000Z";
let seq = 0;

function msg(): EngineMessage {
  return {
    id: "in-0", accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null,
    subject: "letter", from: { name: null, address: ADDR }, to: [], cc: [],
    date: NOW, folder: "INBOX", snippet: "", unread: false,
    hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: NOW,
  } as EngineMessage;
}

function rule(o: Partial<RuleDTO> = {}): RuleDTO {
  return {
    id: "r-news", kind: "sender", match: ADDR, destination: "ohmail/News", priority: 0,
    provenance: "manual", enabled: true, subjectContains: null, bodyContains: null,
    stats: { hits: 0, lastHitAt: null, demotions: 0 }, createdAt: NOW, updatedAt: NOW, ...o,
  } as RuleDTO;
}

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; });

async function mount(locale: "en" | "de", o: Partial<RuleDTO> = {}) {
  act(() => root?.unmount());
  host?.remove();
  const one = msg();
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges([
    { type: "message", op: "create", id: one.id, seq: ++seq, updatedAt: NOW, entity: one },
  ] as SyncChange[]);
  const base = senderScreening(store, one.id, undefined, undefined)!;
  const sender = { ...base, rules: [rule(o)] };
  let card: ContactCardProps | null = null;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(React.createElement(NextIntlClientProvider, {
      locale, messages: locale === "de" ? de : en,
      children: React.createElement(SenderMenu, {
        state: { messageId: one.id, x: 0, y: 0 }, sender,
        renderCard: (props: ContactCardProps) => { card = props; return null; },
        onChoose: () => undefined, onOpenDetail: () => undefined, onClose: () => undefined,
        rulesFor: () => ({ lines: [], inside: null, worthShowing: false }),
      }),
    }));
  });
  return {
    note: () => card!.rules![0]!.note,
    widen: () => act(() => card!.scope!.onChange!("domain")),
  };
}

describe("the card's rule note shows both conditions of a rule", () => {
  it("a subject and a body term are both named, before and after the switch", async () => {
    const card = await mount("en", { subjectContains: "Invoice", bodyContains: "Berlin" });
    expect(card.note()).toBe("Subject contains “Invoice” · Text contains “Berlin”");
    card.widen();
    expect(card.note()).toBe(
      "letters@vendor.example · Subject contains “Invoice” · Text contains “Berlin”",
    );
  });

  it("the same pair reads in German, and no term leaves the all-mail sentence", async () => {
    const card = await mount("de", { subjectContains: "Invoice", bodyContains: "Berlin" });
    expect(card.note()).toBe("Betreff enthält „Invoice“ · Text enthält „Berlin“");
    const bare = await mount("en");
    expect(bare.note()).toBe("All their mail");
  });
});