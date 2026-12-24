/** @vitest-environment jsdom */
import "../../../test/support/skipped-waits.js";
import "./_mail-shell.js"; // loaded before the first case, so no case's limit pays for a cold load
import type { EngineDraft } from "@ohmail/wire";
import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../messages/en.json";
import de from "../messages/de.json";
import { mountShell, stubDom, unmountAll } from "./_draft-shell.js";

/**
 * ═══ WHAT THE DRAFTS SCREEN SAYS AFTER A HANDOVER ════════════════════════════════════════
 *
 * `QAO-SCHEDULED-SEND-ORPHANED-BY-MIGRATION`'s surface half, and the reason the row is HIGH
 * rather than a bookkeeping note. The measured screen:
 *
 *   Scheduled
 *   Invoice for the paper order        Sends Tue 14:50
 *
 * for a Tuesday 14:50 that had gone, on an install that could never send it and would never say
 * so. `scheduleLabel` prints a past instant as an ordinary weekday and clock with no past-tense
 * marker, so the promise renders identically before and after its own moment — for ever.
 *
 * The stored row moves the appointment from Scheduled to Drafts. The view explains the failure
 * in the standing `scheduleFailedNote` frame, translating known handover reasons for German
 * readers and keeping details of other failures.
 *
 * ── HOW TO WATCH IT FAIL ─────────────────────────────────────────────────────────────────
 *
 * Delete the `d.status === "draft" && d.sendError` note from the mounted Drafts list and the second case
 * goes red with the row carrying no sentence at all — a message the person was promised would
 * send, sitting silently in Drafts. Run.
 */

const NOW = new Date("2026-09-01T15:00:00.000Z");
/**
 * `STAND_DOWN_SEND_SENTENCES["organized_elsewhere:cloud"]`, written out rather than imported.
 *
 * This app does not depend on `@trafficflow/db` and must not start to for a test — the browser
 * bundle has no business naming the server's schema package, and `pnpm -F @ohmail/webapp
 * typecheck`, which DOES typecheck this directory, would not resolve it. The drift that invites is
 * closed from the other side: `packages/db/test/stand-down-sends-census.test.ts` reads THIS FILE
 * and asserts the sentence quoted here is the one the database stores.
 */
const SENTENCE =
  "ohmail Cloud took over organizing this mailbox, so the scheduled send was not made here. "
  + "Schedule it again where the mailbox is organized now.";

const draft = (over: Partial<EngineDraft> = {}): EngineDraft => ({
  id: "d1",
  mailboxId: "mb-1",
  threadId: null,
  inReplyToMessageId: null,
  subject: "Invoice for the paper order",
  body: "The only copy of this text lives in this row.",
  to: [{ name: null, address: "sam@customer.example" }],
  cc: [],
  bcc: [],
  rationale: null,
  status: "draft",
  createdAt: "2026-09-01T09:00:00.000Z",
  updatedAt: "2026-09-01T14:29:00.000Z",
  ...over,
});

beforeEach(() => {
  vi.setSystemTime(NOW);
  stubDom();
});
afterEach(unmountAll);

describe("a scheduled send a handover ended", () => {
  it("BEFORE the fix the screen promises a time that has gone", async () => {
    // The orphan, rendered. This is not a guard on new code — it is the measurement, kept, so
    // that the case below is legible as the change and so that a future edit to `scheduleLabel`
    // cannot quietly make a past appointment read as a future one somewhere else.
    await mountShell("#/drafts", [], [draft({ status: "scheduled", sendAt: "2026-09-01T14:50:00.000Z" })]);
    const scheduled = await screen.findByRole("region", { name: "Scheduled" });
    const text = scheduled.textContent ?? "";
    expect(text).toContain("Scheduled");
    // The CLOCK, matched as a shape rather than as a literal: `scheduleLabel` renders in the
    // reader's own zone (`activeFormatZone()`, which this provider does not drive), so a literal
    // "14:50" would be an assertion about the machine running the suite. The claim is that a PAST
    // instant renders with no past-tense marker at all — the same "Sends {when}" a future one
    // gets, here the clock alone because the instant is earlier the same day. The row shows the
    // clock where other rows show their date, and says the whole sentence to a screen reader.
    const row = within(scheduled).getByRole("button", { name: /Invoice for the paper order/ });
    const said = row.getAttribute("aria-description") ?? "";
    expect(said, "the measured sentence: a past instant printed as a plain clock")
      .toMatch(/^Sends \d{2}:\d{2}$/);
    expect(text, "the row shows the clock it speaks").toContain(said.replace("Sends ", ""));
  });

  it("AFTER it the row is an ordinary draft that says it was not sent, and why", async () => {
    // Exactly what `closeStoodDownAppointments` leaves: `status:'draft'`, no `sendAt`, the
    // sentence in `sendError`. The shared `draftsList` selector puts such a row in Drafts and the
    // `scheduled` list is empty, which is what removes the promise from the screen.
    const shell = await mountShell("#/drafts", [], [draft({ sendError: SENTENCE })]);
    (await screen.findByRole("button", { name: /Invoice for the paper order/ })).parentElement!;
    const text = shell.el.textContent ?? "";

    // The promise is GONE — no heading, no "Sends", no time.
    expect(text, "the appointment is still being promised").not.toMatch(/Sends \w/);
    // And the section itself is gone — the mounted Drafts list renders the heading only for a non-empty
    // list, so an empty one takes the promise off the screen rather than leaving an empty shelf.
    expect(text, "the Scheduled section is still on screen with nothing in it")
      .not.toMatch(/Scheduled[A-Z]/);
    expect(screen.queryByRole("region", { name: "Scheduled" })).toBeNull();

    // And the row says what happened, in the frame this surface already had.
    expect(text).toContain(
      "This message wasn't sent at its scheduled time: ohmail Cloud took over organizing this "
      + "mailbox, so the scheduled send was not made here. Schedule it again where the mailbox "
      + "is organized now.",
    );
    // The message itself is still here — the whole point of failing rather than dropping it.
    expect(text).toContain("Invoice for the paper order");
  });

  it("explains a known handover in German and keeps other failure details", async () => {
    const handovers = [
      ["standDownSendCloud", "Invoice for the paper order"],
      ["standDownSendLocal", "Handover to another machine"],
      ["standDownSendMobile", "Handover to a phone"],
      ["standDownSendUnknown", "Handover to another organizer"],
    ] as const;
    // The database census verifies every English catalogue entry against the stored sentence.
    const rows = handovers.map(([key, subject]) => draft({ id: key, subject, sendError: en.drafts[key] }));
    const otherReason = "The server returned a temporary failure.";
    const shell = await mountShell("#/drafts", [], [
      ...rows,
      draft({ id: "other", subject: "A separate message", sendError: otherReason }),
    ]);
    await shell.setLocale("de");
    for (const [key, subject] of handovers) {
      const row = (await screen.findByRole("button", { name: new RegExp(subject) })).parentElement!;
      expect(row.textContent, subject).toContain(de.drafts[key]);
      expect(row.textContent, subject).not.toContain(en.drafts[key]);
    }
    const text = shell.el.textContent ?? "";
    expect(text).toContain(
      "Diese Nachricht wurde zur geplanten Zeit nicht gesendet: ohmail Cloud hat die Organisation "
      + "dieses Postfachs übernommen. Plane den Versand dort erneut, wo das Postfach jetzt organisiert wird.",
    );
    expect(text).toContain(otherReason);
  });
});
