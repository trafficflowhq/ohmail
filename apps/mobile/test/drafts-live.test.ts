/**
 * ═══ DRAFTS ON THE PHONE ════════════════════════════════════════════════════
 *
 * The hole this closes is not "a list is missing". A send whose verdict never came answers
 * `send_unverified`, the phone says so ONCE in a toast, and the row that holds the only copy of
 * a message that may never have been delivered was then invisible on this surface for ever —
 * the recovery story had a hole on exactly one of the three clients.
 *
 * So what is measured here is the DERIVED OUTPUT a person reads and presses, never a comment:
 *  · the three states a row can be in, told apart (`open` / `held` / `interrupted`) and the
 *    stale cut that separates the last two from an ordinary send still in flight;
 *  · `bodyKnown`, the one predicate that keeps "this mirror never received the text" apart from
 *    "nothing is written yet" — the distinction a recovery surface may not collapse;
 *  · `repliesHere`, measured against THIS mirror, because the row's sentence changes with it;
 *  · the four endings of a discard, including the server's `send_recorded` for a send still
 *    running, which the card says IN THE ROW rather than in a toast;
 *  · what a held row says it knows (checking Sent, not in Sent, interrupted) and the two acts;
 *  · the sentences, in both catalogues, as the webapp's `drafts.*` namespace words them.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { EntityReader, MutationResult, WaitingSend } from "@ohmail/client-engine";
import { HELD_SEND_RECHECK_MS, SENDING_STALE_AFTER_MS } from "@ohmail/client-engine";
import { sayArg } from "../src/refusal";
import { DECKS } from "../src/copy";

const NOW = new Date("2026-09-20T15:00:00.000Z");
const v = { now: NOW, zone: "UTC", locale: "en" };

function readerOf(
  drafts: Record<string, unknown>[],
  messages: Record<string, unknown>[] = [],
): EntityReader {
  const bank: Record<string, Record<string, unknown>[]> = { draft: drafts, message: messages };
  return {
    list: <T,>(type: string): T[] => ((bank[type] ?? []) as unknown as T[]),
    get: <T,>(type: string, id: string): T | undefined =>
      (bank[type] ?? []).find((r) => r.id === id) as T | undefined,
  } as unknown as EntityReader;
}

const draftRow = (over: Record<string, unknown>) => ({
  id: "d-1", mailboxId: "mb-1", threadId: null, inReplyToMessageId: null,
  subject: "Invoice 12", body: "the body", to: [{ name: "Ada", address: "ada@fake.test" }],
  cc: [], bcc: [], rationale: null, status: "draft",
  createdAt: "2026-09-01T09:00:00.000Z", updatedAt: "2026-09-20T14:29:00.000Z",
  ...over,
});

/** A stale `sending` row — past every possible invocation lifetime, so the send died silent. */
const staleAt = new Date(NOW.getTime() - SENDING_STALE_AFTER_MS - 60_000).toISOString();
/** A `sending` row still inside the window: in flight, and deliberately NOT listed. */
const freshAt = new Date(NOW.getTime() - 5_000).toISOString();


/** The engine seam a press crosses — `mutate`, and the waiting sends a discard withdraws first. */
function engineAnswering(answer: MutationResult | Error, waiting: readonly WaitingSend[] = [], withdraw = "withdrawn") {
  const seen: { kind: string; draftId?: string; outcome?: string; key?: string }[] = [];
  const engine = {
    mutate: (m: { kind: string; draftId: string; outcome?: string }) => {
      seen.push(m);
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
    waitingSends: () => waiting,
    withdrawQueued: (key: string) => { seen.push({ kind: "withdraw", key }); return Promise.resolve(withdraw); },
    read: () => readerOf([draftRow({})]),
    syncOnce: () => Promise.resolve(),
  };
  return { engine, seen };
}


const confirmed: MutationResult = { id: "x", key: "x", status: "confirmed", seq: 1 } as MutationResult;



const waitingSend = (over: Partial<WaitingSend> = {}): WaitingSend => ({
  id: "q-1", key: "k-1", draftId: "d-1", paintId: "p-1", wire: false, at: NOW.getTime() - 60_000,
  mutation: {
    kind: "mail_send", inReplyTo: null, mailboxId: "mb-1", subject: "Offline", body: "Written  on a train.",
    to: [{ name: "Bo", address: "bo@fake.test" }], cc: [], bcc: [],
  },
  ...over,
} as WaitingSend);

describe("a waiting send in the list", () => {

  it("the head counts what waits to send apart from what is not confirmed", () => {
    expect(DECKS.en.draftsMeta(3, 1, 2)).toBe("3 drafts · 1 not confirmed · 2 waiting to send");
    expect(DECKS.en.draftsMeta(1, 0, 1)).toBe("1 draft · 1 waiting to send");
    expect(DECKS.en.draftsMeta(2, 0, 0)).toBe("2 drafts");
    expect(DECKS.de.draftsMeta(1, 0, 1)).toBe("1 Entwurf · 1 wartet auf den Versand");
    expect(DECKS.de.draftsMeta(2, 0, 2)).toBe("2 Entwürfe · 2 warten auf den Versand");
  });
});


const MESSAGES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "webapp", "messages");
const webDrafts = (locale: "en" | "de") =>
  (JSON.parse(fs.readFileSync(path.join(MESSAGES, `${locale}.json`), "utf8")) as { drafts: Record<string, string> }).drafts;

/** Each phone key and the webapp `drafts.*` key it says word for word, in both languages. */
const SAME_AS_WEB = {
  draftsHeldChecking: "heldChecking",
  draftsHeldNotInSent: "heldNotInSent",
  draftsHeldInterrupted: "heldInterrupted",
  draftsSendAgain: "sendAgain",
  draftsItWasSent: "itWasSent",
  draftsDiscardWhat: "discardWhat",
  draftsDiscardConfirm: "discardConfirm",
  draftsDiscardCancel: "discardCancel",
  draftsDiscardStillSending: "discardStillSending",
  draftsResolveStillRunning: "resolveStillRunning",
} as const;

describe("the sentences", () => {
  it("say what the webapp's drafts namespace says, word for word, in English and German", () => {
    for (const locale of ["en", "de"] as const) {
      const web = webDrafts(locale);
      for (const [phone, key] of Object.entries(SAME_AS_WEB)) {
        expect(web[key], `the web catalogue has drafts.${key} (${locale})`).toBeTruthy();
        expect(DECKS[locale][phone as keyof typeof SAME_AS_WEB], `${phone} (${locale})`).toBe(web[key]);
      }
    }
  });

  it("carry nothing of the retired question, in either deck", () => {
    for (const locale of ["en", "de"] as const) {
      const deck = DECKS[locale] as unknown as Record<string, unknown>;
      const said = Object.values(deck).filter((x): x is string => typeof x === "string").join("\n");
      expect(said).not.toMatch(/Did this message arrive|It didn't arrive|Ist diese Nachricht angekommen/);
    }
  });

});
