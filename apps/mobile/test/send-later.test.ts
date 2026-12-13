/**
 * SEND LATER ON THE PHONE (mail 0077) — the composer's second way for a message to end, and
 * the Scheduled surface that holds what it produced, driven through the SAME `bootEngine`
 * composition the app runs, against the loopback mail server's real `/drafts/:id/schedule`
 * routes.
 *
 * What bites:
 *  · the press becomes an APPOINTMENT, not a delivery — `POST /drafts` then
 *    `POST /drafts/:id/schedule`, and NOTHING reaches `/send`;
 *  · a plain reply's mutation is byte-identical to the one built before the field existed —
 *    no `sendAt` key on the wire, no scheduled row in the mirror;
 *  · the confirmed sentence NEVER says "sent" over a message still on the account;
 *  · the empty-body refusal is judged before the appointment, exactly as before the signature;
 *  · CANCEL has three outcomes and only `confirmed` is a cancellation — the server's 409
 *    ("already being sent") and a queued cancel each get their own sentence;
 *  · the Scheduled projection lists soonest-first, keeps a row whose time is unknown, and says
 *    so rather than inventing one;
 *  · the picker cannot name a past instant: the hour rows are filtered by the lead, the evening
 *    preset drops inside it, and the press re-checks against the real clock.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { sayArg } from "../src/refusal";
import type { EntityReader } from "@ohmail/client-engine";
import { bootEngine, type MobileEngineDeps } from "../src/engine/boot";
import {
  WALL_CLOCK_CASES, WALL_CLOCK_ZONE, askedTime, daysAhead,
} from "../../../test/support/wall-clock-days";
import { Copy } from "../src/copy";
import { DE } from "../src/copy.de";
import { dto, listen, mailServer } from "./helpers/mail-server";
import { sqlWorld } from "./helpers/pair-server";

const world = sqlWorld();
const uuid = (() => {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
})();
const deps: MobileEngineDeps = { openExecutor: world.open, deleteDatabase: world.drop, uuid };


const wire = (fake: ReturnType<typeof mailServer>, method: string, path: RegExp | string) =>
  fake.seen.filter((r) => r.method === method && (typeof path === "string" ? r.url === path : path.test(r.url)));

/** An instant far enough ahead that no clock skew inside a test run can make it past. */
const soon = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();

/* ── the appointment on the wire ─────────────────────────────────────────────────────────── */




/* ── the cancel's three outcomes ─────────────────────────────────────────────────────────── */


/* ── the Scheduled projection ────────────────────────────────────────────────────────────── */

/** A bare reader over hand-built draft rows — the projection's own contract, no wire needed. */
function readerOf(drafts: Record<string, unknown>[]): EntityReader {
  return {
    list: <T,>(type: string): T[] => (type === "draft" ? (drafts as unknown as T[]) : []),
    get: <T,>(type: string, id: string): T | undefined =>
      type === "draft" ? (drafts.find((d) => d.id === id) as T | undefined) : undefined,
  } as unknown as EntityReader;
}

const draftRow = (over: Record<string, unknown>) => ({
  id: "d-x", mailboxId: "mb-1", threadId: null, inReplyToMessageId: null,
  subject: "Invoice 12", body: "the body", to: [{ name: "Ada", address: "ada@fake.test" }],
  cc: [], bcc: [], rationale: null, status: "scheduled",
  createdAt: "2026-08-30T09:00:00.000Z", updatedAt: "2026-08-30T09:00:00.000Z",
  ...over,
});


/* ── the clock the picker and the labels read ────────────────────────────────────────────── */




/* ── the surfaces, pinned to their source ───────────────────────────────────────────────── */

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const read = (p: string) => readFileSync(at(p), "utf8");
const en = JSON.parse(read("../../webapp/messages/en.json")) as {
  compose: Record<string, string>;
  drafts: Record<string, string>;
};

const de = JSON.parse(read("../../webapp/messages/de.json")) as typeof en;

describe("the Send-later strings are the webapp catalogue's, word for word", () => {
  it("the composer's", () => {
    expect(Copy.sendLater).toBe(en.compose.sendLater);
    expect(Copy.sendLaterWhat).toBe(en.compose.sendLaterWhat);
    expect(Copy.sendLaterTonight("Fri 18:00")).toBe(en.compose.sendLaterTonight!.replace("{when}", "Fri 18:00"));
    expect(Copy.sendLaterTomorrow("Sat 09:00")).toBe(en.compose.sendLaterTomorrow!.replace("{when}", "Sat 09:00"));
    expect(Copy.sendLaterThisMorning("09:00")).toBe(en.compose.sendLaterThisMorning!.replace("{when}", "09:00"));
    expect(Copy.sendLaterMonday("Mon 09:00")).toBe(en.compose.sendLaterMonday!.replace("{when}", "Mon 09:00"));
    expect(Copy.sendLaterPick).toBe(en.compose.sendLaterPick);
    expect(Copy.sendLaterClose).toBe(en.compose.sendLaterClose);
    expect(Copy.sendLaterPast).toBe(en.compose.sendLaterPast);
    expect(Copy.sendLaterZone("Europe/Zurich")).toBe(en.compose.sendLaterZone!.replace("{zone}", "Europe/Zurich"));
    expect(Copy.sendLaterUnavailable).toBe(en.compose.sendLaterUnavailable);
    expect(Copy.scheduledFor("Fri 18:00")).toBe("Scheduled for Fri 18:00.");
    expect(DE.scheduledFor("Fr. 18:00")).toBe("Versand für Fr. 18:00 geplant.");
    expect(DE.scheduledFor("Fr. 18:00")).toBe(de.compose.toastScheduled!.replace("{when}", "Fr. 18:00"));
    expect(Copy.scheduledFor("Fri 18:00")).toBe(en.compose.toastScheduled!.replace("{when}", "Fri 18:00"));
  });

  it("the Scheduled surface's", () => {
    expect(Copy.scheduled).toBe(en.drafts.scheduledTitle);
    expect(Copy.scheduledWhen("Fri 18:00")).toBe(en.drafts.scheduledWhen!.replace("{when}", "Fri 18:00"));
    expect(Copy.scheduledCancel).toBe(en.drafts.scheduledCancel);
    expect(Copy.scheduledNoSubject).toBe(en.drafts.noSubject);
    expect(DE.scheduledNoRecipient).toBe(de.drafts.noRecipient);
    expect(Copy.scheduledNoRecipient).toBe(en.drafts.noRecipient);
    expect(Copy.scheduleFailedNote("nope")).toBe(en.drafts.scheduleFailedNote!.replace("{reason}", "nope"));
    expect(Copy.scheduleCancelled).toBe(en.drafts.scheduleCancelled);
    expect(Copy.scheduleCancelTooLate).toBe(en.drafts.scheduleCancelTooLate);
    expect(Copy.scheduleCancelQueued).toBe(en.drafts.scheduleCancelQueued);
  });
});


/* ─────────────────────────────────────────────────────────────────────────────────────────
   THE TWO NIGHTS A YEAR — the phone's half of the one composition.

   `todayEvening` and `dayAtHour` wrote the hour with `Date`'s local setters, which answer a
   skipped or a repeated wall clock without saying which rule they applied, and counted the day
   in the PROCESS's zone rather than the reader's. Every row below is the answer the shared
   table at `test/support/wall-clock-days.ts` holds — the SAME file the webapp's
   `resurface-dst` suite asserts against, so a surface that composes its own arithmetic fails
   here rather than in a sibling test nobody runs in the same pass.
   ───────────────────────────────────────────────────────────────────────────────────────── */

