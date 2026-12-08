/* @reads: apps/mobile/src/ui/MessageActions.tsx apps/mobile/src/net/pairing.ts */
/**
 * A SEND PRESSED WITH NO NETWORK WAITS, ONCE, AND GOES WHEN THE NETWORK IS BACK.
 *
 * The standalone door through this app's own `bootEngine` composition, over a local door that
 * answers as the engine does when it cannot reach the mail server (`409 {status: "failed"}`).
 * Measured on the base: every offline press reached the engine, failed, and left a draft row; a
 * press again was a new key and another row. The network is the door's (`net/network-door.ts`),
 * driven by a reader this file owns. The composer is read, not rendered (`fourth-door.test.ts`).
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { bootEngine, LOCAL_ENGINE_ORIGIN, type LocalEngineDoor, type MobileEngineDeps } from "../src/engine/boot";
import { queuedCaptionKey, sendWaitsForNetwork } from "../src/engine/send-waits";
import { installNetworkReader, networkNow, type NetworkReader } from "../src/net/network-door";
import { Copy } from "../src/copy";
import { sayArg } from "../src/refusal";
import { dto, listen, mailServer } from "./helpers/mail-server";
import { sqlWorld } from "./helpers/pair-server";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PAIRING = readFileSync(join(APP, "src/net/pairing.ts"), "utf8");
const uuid = (() => {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
})();

afterEach(() => { installNetworkReader(null); });

/** The platform's reader, turned by hand. */
function networkSwitch(start: "online" | "offline"): { reader: NetworkReader; set(s: "online" | "offline"): void } {
  let state = start;
  const listeners = new Set<(r: unknown) => void>();
  return {
    reader: { read: () => state, subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l); }; } },
    set(s) { state = s; for (const l of [...listeners]) l(s); },
  };
}

/** One standalone phone: the loopback server stands in for the engine behind the local door. */

/** The send route's re-arm: a passing refusal of the mail server, offered again after the wait it names. */
const offeredAgain = (): Response => new Response(JSON.stringify({ error: {
  code: "send_unreachable", message: "your mail server could not be reached", retryable: true, details: { retryAfter: 2 },
} }), { status: 424, headers: { "content-type": "application/json", "retry-after": "2" } });
/** The same re-arm over our own per-mailbox IMAP cap: a forward's read found both of the mailbox's slots in use. */
const capOfferedAgain = (): Response => new Response(JSON.stringify({ error: {
  code: "mailbox_busy", message: "this mailbox already has as many live connections as we will open at once", retryable: true,
  details: { retryAfter: 2 },
} }), { status: 429, headers: { "content-type": "application/json", "retry-after": "2" } });
/** A fault of the server's own, retryable: the press flushes the whole queue under its keys. */
const serverFault = (): Response => new Response(JSON.stringify({ error: { code: "server_error", message: "refused by test" } }),
  { status: 500, headers: { "content-type": "application/json" } });

const drafted = (fake: ReturnType<typeof mailServer>) => fake.seen.filter((r) => r.method === "POST" && r.url === "/drafts");
const sendsOf = (fake: ReturnType<typeof mailServer>) =>
  fake.seen.filter((r) => r.method === "POST" && /^\/drafts\/[^/]+\/send$/.test(r.url));
const TO = [{ name: "Bo", address: "bo@fake.test" }];

/** The sheet's way out over a waiting send, as it takes it: decide, then say the sentence it leaves with. */



/* The server offered the send again after a passing refusal, and its window for the key runs out
   two minutes after the press whatever this phone does: a phone that stays offline past it is
   told the refusal on the return and nothing goes. So no sentence may promise the return. */

describe("the decision, in one place", () => {
  it("holds the send step on offline only", () => {
    expect(sendWaitsForNetwork("POST", "/drafts/d-1/send", "offline")).toBe(true);
    expect(sendWaitsForNetwork("post", "/drafts/d-1/send", "offline")).toBe(true);
    expect(sendWaitsForNetwork("POST", "/drafts/d-1/send", "online")).toBe(false);
    expect(sendWaitsForNetwork("POST", "/drafts/d-1/send", "unknown")).toBe(false);
    /* The draft is written, Send later records a time, and the rest of the door is untouched. */
    expect(sendWaitsForNetwork("POST", "/drafts", "offline")).toBe(false);
    expect(sendWaitsForNetwork("POST", "/drafts/d-1/schedule", "offline")).toBe(false);
    expect(sendWaitsForNetwork("GET", "/sync", "offline")).toBe(false);
  });


  it("the standalone boot is the one that hands the network door in", () => {
    const boot = PAIRING.slice(PAIRING.indexOf("origin: LOCAL_ENGINE_ORIGIN,"));
    expect(boot.slice(0, boot.indexOf("});")), "the standalone door boots with no network reader").toContain("network: networkNow,");
  });
});

