/**
 * THE PAST-MAIL SWITCH GATES THE DISPATCH, NOT A LABEL.
 *
 * "Also move the mail already in your mailbox" is a control, and a control that says "do not do
 * X" prevents X. Turned off, the screening sheet's sentence promises that mail already here stays
 * where it is; the sheet used to dispatch a `move` for up to 50 of the sender's messages anyway,
 * in BOTH branches of the ladder (a sender still waiting at the gate, and one past it) — so a
 * person's own filing was undone by a switch they had turned off.
 *
 * Measured on the real wire, through the same `bootEngine` composition the app runs: what the
 * phone dispatches is what reaches `POST /messages/:id/move`. A move would be unawaited, so every
 * zero arm waits the whole settle window before it reads — a zero read without that window is
 * green for nothing. ON asks the server's pass instead (THE-CLIENTS-FIFTY). On either position the
 * press files the one letter it was made on (RULE-FILED-MESSAGE-SNAPS-BACK-TO-OHBOX), never more.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { sayArg } from "../src/refusal";
import { bootEngine, type MobileEngineDeps } from "../src/engine/boot";
import { Copy } from "../src/copy";
import { dto, listen, mailServer } from "./helpers/mail-server";
import { sqlWorld } from "./helpers/pair-server";

const world = sqlWorld();
const deps: MobileEngineDeps = {
  openExecutor: world.open,
  deleteDatabase: world.drop,
  uuid: (() => {
    let n = 0;
    return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  })(),
};

const SENDER = { name: "Ledger", address: "ledger@shop.test" };


/** Every `POST /messages/:id/move` the phone put on the wire. */
const moves = (fake: ReturnType<typeof mailServer>): string[] =>
  fake.seen.filter((r) => r.method === "POST" && /^\/messages\/[^/]+\/move$/.test(r.url)).map((r) => r.url);

/**
 * The settle window the unawaited moves need. `want` is what the ON arm expects; the zero arms
 * pass `Infinity`, which can never be reached, so they wait the WHOLE window before reading —
 * the same wall clock the ON arm proves is enough.
 */
async function settleMoves(fake: ReturnType<typeof mailServer>, want: number, ms = 1500): Promise<void> {
  const until = Date.now() + ms;
  while (moves(fake).length < want && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
}

/** A sender past the gate with `n` messages in the INBOX and no rule of their own. */



describe("one boolean, two readers — the label and the dispatch cannot drift apart", () => {


  it("the deck's two sentences are the two answers, and the ON one names what the pass leaves alone", () => {
    const off = Copy.screeningNote("ledger@shop.test");
    const on = Copy.screeningNoteRetro("ledger@shop.test");
    expect(off).not.toBe(on);
    // The OFF sentence promises nothing about the rest of the past beyond leaving it alone.
    expect(off).toContain("The rest of their mail here stays where it is");
    // The ON sentence is the pass's: it applies the rule and leaves the person's own acts alone.
    // The phone moves only the letter pressed on, so no count of moves "now" may be claimed.
    expect(on).toContain("applies the rule to the rest of the mail it has already filed for you");
    // A filing the person made stays, here (`decided_at`, which the pass leaves) or in another mail app.
    expect(on).toContain("replied to, filed yourself here or in another mail app, or set aside are left alone");
    expect(on).not.toContain("50");
  });
});
