import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { SearchIndex } from "../src/search.js";

/**
 * Hebrew and Arabic vowel signs are combining marks with no composed letter. People leave them out when they type, so
 * a word is found by its plain spelling and by the one with its signs, whichever of the two stands in the letter.
 * Every string here is built from code points, so the marks are what they say they are.
 */

const BASE = {
  accountId: "acct",
  mailboxId: "mb",
  threadId: null,
  messageIdHeader: null,
  to: [],
  cc: [],
  folder: "ohmail/Inbox",
  unread: false,
  hasAttachments: false,
  attachmentCount: 0,
  sensitivity: {
    sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false,
  },
  triage: null,
  labels: [],
  remoteContent: "none",
  updatedAt: "2026-12-01T12:00:00.000Z",
} satisfies Partial<EngineMessage>;

function msg(o: { id: string; subject: string; snippet?: string; name?: string | null }): EngineMessage {
  return {
    ...BASE,
    id: o.id,
    subject: o.subject,
    snippet: o.snippet ?? "",
    from: { name: o.name ?? null, address: "family@example.invalid" },
    date: "2026-12-01T09:00:00.000Z",
  };
}

/** Hebrew bet-resh-yod-tav, the plain spelling. */
const HEBREW_PLAIN = String.fromCharCode(0x05d1, 0x05e8, 0x05d9, 0x05ea);
/** The same word with a sheva and a dagesh under the bet and a hiriq under the resh. */
const HEBREW_POINTS = String.fromCharCode(0x05d1, 0x05b0, 0x05bc, 0x05e8, 0x05b4, 0x05d9, 0x05ea);
/** Arabic seen-lam-mim, the plain spelling. */
const ARABIC_PLAIN = String.fromCharCode(0x0633, 0x0644, 0x0645);
/** The same with a fatha under each of its three letters. */
const ARABIC_POINTS = String.fromCharCode(0x0633, 0x064e, 0x0644, 0x064e, 0x0645, 0x064e);

/** "cafe" with a combining acute — the Latin shape, which NFC composes into one letter. */
const CAFE_DECOMPOSED = `cafe${String.fromCharCode(0x0301)}`;
const CAFE_COMPOSED = String.fromCharCode(0x0063, 0x0061, 0x0066, 0x00e9);

const hits = (idx: SearchIndex, query: string): string[] => idx.search(query).items.map((h) => h.message.id);

describe("a letter written with vowel signs", () => {
  it("is found by the word as anyone types it, in Hebrew as in Arabic", () => {
    const idx = new SearchIndex();
    idx.add(msg({ id: "he-plain", subject: HEBREW_PLAIN }));
    idx.add(msg({ id: "he-points", subject: HEBREW_POINTS }));
    idx.add(msg({ id: "ar-plain", subject: ARABIC_PLAIN }));
    idx.add(msg({ id: "ar-points", subject: ARABIC_POINTS }));

    // The control: the index answers a spelling that stands in a subject as it is written.
    expect(hits(idx, HEBREW_PLAIN)).toContain("he-plain");
    expect(hits(idx, ARABIC_PLAIN)).toContain("ar-plain");

    for (const query of [HEBREW_PLAIN, HEBREW_POINTS])
      expect(hits(idx, query).sort()).toEqual(["he-plain", "he-points"]);
    for (const query of [ARABIC_PLAIN, ARABIC_POINTS])
      expect(hits(idx, query).sort()).toEqual(["ar-plain", "ar-points"]);
  });

  it("is found inside a longer subject, in a preview, and by the sender's name", () => {
    const idx = new SearchIndex();
    idx.add(msg({
      id: "mixed",
      subject: `the covenant ${HEBREW_POINTS} again`,
      snippet: `meeting ${HEBREW_POINTS} tomorrow`,
      name: HEBREW_POINTS,
    }));
    expect(hits(idx, HEBREW_PLAIN)).toContain("mixed");
  });

  it("the Latin control: one accent spelling already is the other, and stays so", () => {
    const idx = new SearchIndex();
    idx.add(msg({ id: "latin", subject: CAFE_COMPOSED }));
    expect(hits(idx, CAFE_DECOMPOSED)).toEqual(["latin"]);
    expect(hits(idx, CAFE_COMPOSED)).toEqual(["latin"]);
  });
});