import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { SearchIndex } from "../src/search.js";

/**
 * Pasted text often carries the decomposed umlaut spelling ("Büro" as u + combining diaeresis). The local search
 * must read both spellings as the same word, in the index and in the query, with and behind a minus sign.
 */

const BASE = {
  accountId: "acct",
  mailboxId: "mb",
  threadId: null,
  messageIdHeader: null,
  to: [],
  cc: [],
  folder: "ohmail/News",
  unread: false,
  hasAttachments: false,
  attachmentCount: 0,
  sensitivity: {
    sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false,
  },
  triage: null,
  labels: [],
  remoteContent: "none",
  updatedAt: "2026-09-08T12:00:00.000Z",
} satisfies Partial<EngineMessage>;

function msg(id: string, subject: string): EngineMessage {
  return {
    ...BASE,
    id,
    subject,
    from: { name: null, address: "someone@mail.test" },
    snippet: "",
    date: "2026-09-01T09:00:00.000Z",
  };
}

function corpus(): SearchIndex {
  const idx = new SearchIndex();
  idx.add(msg("a", "Büro Zürich"));
  idx.add(msg("b", "Bu ro Zu rich"));
  idx.add(msg("c", "Zürich"));
  idx.add(msg("d", "Büro".normalize("NFD")));
  idx.add(msg("e", "Büro.pdf".normalize("NFD")));
  return idx;
}

const ids = (hits: { message: EngineMessage }[]): string[] => hits.map((h) => h.message.id);

describe("a pasted umlaut reads as the composed word", () => {
  it("either spelling of the query reaches the composed and the decomposed letters", () => {
    for (const form of ["NFC", "NFD"] as const) {
      expect(ids(corpus().search("Büro".normalize(form)).items), form).toEqual(["e", "d", "a"]);
    }
  });

  it("a decomposed umlaut behind the minus leaves the letter out", () => {
    expect(ids(corpus().search("Zürich -Büro".normalize("NFD")).items)).toEqual(["c"]);
  });

  it("a typed filename reaches the decomposed letter that carries it", () => {
    expect(ids(corpus().search("Büro.pdf").items)).toEqual(["e"]);
  });

  it("plain spaced words still reach only their own letter", () => {
    expect(ids(corpus().search("Bu ro").items)).toEqual(["b"]);
  });
});