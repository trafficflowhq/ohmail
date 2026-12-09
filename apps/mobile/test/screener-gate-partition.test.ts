/**
 * THE PAIRED PHONE'S SCREENER IS THE SERVER'S QUEUE — measured on a device, then fixed here.
 *
 * ── THE DEFECT ────────────────────────────────────────────────────────────────────────────
 *
 * On the rig (AVD `ohmail-r8`, the paired shot account, a release build off main) `GET /screener`
 * answered NINE waiting senders — one message each, every one of them physically in
 * `ohmail/Screener` — and the phone's Screener settled at FOUR. Not the cutline (all nine are
 * post-cutoff under the account's own answer), not a short mirror (all nine open on the phone
 * with real bodies), not the grouping key.
 *
 * `consentPartition` re-homes a DECIDED sender's gate mail to the rule's destination — "a ruled
 * sender presents in the rule's destination (zero server moves)", which is the right answer for
 * the Ohbox. `screenerSegments` then groups by folder over that projection, so those senders were
 * no longer at the gate and left the queue. The five missing each carried an ENABLED sender rule
 * pointing at INBOX, Reads or Receipts, written weeks BEFORE their mail arrived — the rule exists,
 * the mail is still held, and the server still asks. The server's own queue consults no rules at
 * all (`screener-service.ts#list` over `heldSenderPage`), so the two ends were answering two
 * different questions and the phone showed the narrower one as the mailbox's own count.
 *
 * The webapp derives its queue from the SAME call over the same projection
 * (`apps/webapp/app/shell/screener-state.ts`), so the browser answers 4 on this input too.
 *
 * ── THE INVARIANT ─────────────────────────────────────────────────────────────────────────
 *
 * On a PAIRED door the Screener shows the server's set — the senders `GET /screener` returns —
 * and a message the server holds in `ohmail/Screener` is titled Screener on the reading screen.
 * The client partition is the STANDALONE door's answer, and on a paired door it is the offline
 * fallback, labelled as one.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FOLDER_OF_VIEW, type OhmailEngine } from "@ohmail/client-engine";
import { bootEngine, type MobileEngineDeps } from "../src/engine/boot";
import { readScreenerWaiting, type ServerWaitingSender } from "../src/net/screener";
import type { ConnectedSession } from "../src/net/pairing";
import { dto, listen, mailServer, ruleDto } from "./helpers/mail-server";
import { sqlWorld } from "./helpers/pair-server";

const NOW = new Date("2026-09-11T12:00:00.000Z");
/** The shot account's own answer, as `GET /consent` gave it: every sender below is post-cutoff. */
const ACCOUNT = { dormancyDays: 60, baselineAt: "2026-08-12T01:21:58.372Z", scope: "window" } as const;
/** The posture every caller here is in: the consent read landed, and this is what it said. */
const RECENT = "2026-09-01T08:00:00.000Z";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), "utf8");
const world = sqlWorld();
const deps: MobileEngineDeps = {
  openExecutor: world.open,
  deleteDatabase: world.drop,
  uuid: (() => { let n = 0; return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`; })(),
};

/** The queue read asks through the engine's own door, so the session carries the booted engine. */
function sessionFor(origin: string, engine: OhmailEngine): ConnectedSession {
  return {
    profile: { origin },
    engine,
    fetch: (url: string, init?: RequestInit) => globalThis.fetch(url, init),
  } as unknown as ConnectedSession;
}

async function bootOn(origin: string) {
  const boot = await bootEngine(deps, { origin, token: "tok-1", accountId: "acct-1" });
  if (boot.kind !== "ready") throw new Error("boot refused");
  await boot.verifyIdentity();
  await boot.engine.start();
  return boot;
}

/** One stranger's message, held at the gate. */
function held(fake: ReturnType<typeof mailServer>, n: number, date = RECENT): void {
  fake.addMessage(dto(`s${n}`, {
    subject: `From stranger ${n}`,
    folder: FOLDER_OF_VIEW.screener,
    from: { name: `Stranger ${n}`, address: `stranger${n}@fake.test` },
    date,
    unread: false,
  }));
}

/**
 * THE MEASURED SHAPE, as a fixture: five held senders, three of them carrying an enabled rule
 * that lets them through — the three destinations the rig's five actually carried.
 */
function fiveHeldThreeRuled(fake: ReturnType<typeof mailServer>): void {
  for (const n of [1, 2, 3, 4, 5]) held(fake, n);
  fake.addRule(ruleDto("r-2", "sender", "stranger2@fake.test", "INBOX"));
  fake.addRule(ruleDto("r-3", "sender", "stranger3@fake.test", "ohmail/News"));
  fake.addRule(ruleDto("r-4", "sender", "stranger4@fake.test", "ohmail/Receipts"));
}



describe("the read itself", () => {
  it("follows the cursor to the end of the queue", async () => {
    const fake = mailServer();
    const origin = await listen(fake.server);
    try {
      for (const n of [1, 2, 3, 4, 5]) held(fake, n, `2026-09-0${n}${"T"}08:00:00.000Z`);
      fake.setScreenerPageSize(2);
      const boot = await bootOn(origin);
      const server = await readScreenerWaiting(sessionFor(origin, boot.engine));
      expect(server!.map((s) => s.address).sort()).toEqual(
        [1, 2, 3, 4, 5].map((n) => `stranger${n}@fake.test`),
      );
      boot.store.close();
    } finally {
      fake.server.close();
    }
  });



});
