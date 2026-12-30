/** @vitest-environment jsdom */
/**
 * A misspelt word in a list's field while the store does not answer: the device's own index has the letter among the
 * similar ones, and it stands under the list as it does on the Search page.
 */
import { renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { SearchIndex, type OhmailEngine } from "@ohmail/client-engine";
import { EngineContext, type EngineBinding } from "../../src/engine/context.js";
import { createQuickStore, QuickScope } from "../../src/lists/quick-find.js";
import { useQuickElsewhere } from "../../src/lists/quick-elsewhere.js";

const BASE = {
  accountId: "acct",
  mailboxId: "mb",
  threadId: null,
  messageIdHeader: null,
  to: [],
  cc: [],
  unread: false,
  hasAttachments: false,
  attachmentCount: 0,
  sensitivity: {
    sensitive: false,
    category: null,
    no_ai: false,
    no_forward: false,
    no_kb: false,
    priority: false,
  },
  triage: null,
  labels: [],
  remoteContent: "none",
  updatedAt: "2026-12-01T12:00:00.000Z",
} satisfies Partial<EngineMessage>;

/** One letter in the mirror, in a folder the list does not hold: the rest of the mail's own. */
const invoice = {
  ...BASE,
  id: "inv-1",
  subject: "Invoice for March",
  from: { name: "Petra", address: "petra@mail.test" },
  snippet: "The invoice for March is attached.",
  date: "2026-12-02T09:00:00.000Z",
  folder: "News",
} as EngineMessage;

function world(words: string) {
  const idx = new SearchIndex();
  idx.add(invoice);
  const store = createQuickStore();
  store.setQuickWords("ohbox", words);
  store.widenQuick("ohbox");
  /* The engine's doors the walk reads; the store answers nothing, as offline and the demo do. */
  const engine = {
    subscribe: () => () => undefined,
    searchIndexRevision: () => 1,
    search: (q: string, opts: unknown) => idx.search(q, opts as never),
    serverSearchAvailable: () => false,
    resetStorePages: () => undefined,
  } as unknown as OhmailEngine;
  const binding = { engine, demo: false, serverDemo: false } as EngineBinding;
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(
      EngineContext.Provider,
      { value: binding },
      createElement(QuickScope.Provider, { value: store }, children),
    );
  return { idx, render: () => renderHook(() => useQuickElsewhere("ohbox"), { wrapper }) };
}

describe("a misspelt word under a list's words", () => {
  it("the index answers it in its own second tier, with nothing in the first", () => {
    const { idx } = world("invoce");
    const answer = idx.search("invoce");
    expect(answer.items).toHaveLength(0);
    expect(answer.tier).toBe("similar");
    expect(answer.similar.map((hit) => hit.message.id)).toEqual(["inv-1"]);
  });

  it("the same word spelled right shows the letter under the list", () => {
    const { render } = world("invoice");
    expect(render().result.current.map((m) => m.id)).toEqual(["inv-1"]);
  });

  it("the misspelt word shows the letter the index found, while the store does not answer", () => {
    const { render } = world("invoce");
    expect(render().result.current.map((m) => m.id)).toEqual(["inv-1"]);
  });
});
