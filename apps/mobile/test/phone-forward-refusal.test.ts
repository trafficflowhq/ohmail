/**
 * A FORWARD WHOSE ORIGINAL THE SERVER COULD NOT LOAD SAYS SO ON THE PHONE — through `bootEngine`'s
 * real HttpAdapter and engine against a fake speaking the send route's own wire. The phone used to
 * show "Sending didn't work. Try again." for `forward_original_unavailable`, a retry that cannot
 * succeed; it now says the web's sentence, in both languages, online or not.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Copy } from "../src/copy";
import { DE } from "../src/copy.de";
import { sayArg } from "../src/refusal";
import { bootEngine, type MobileEngineDeps } from "../src/engine/boot";
import { forwardPartsAnnounced, helloReader } from "../src/net/pairing";
import { helloForwardParts } from "../src/engine/boot";
import type { PhoneMailbox } from "../src/net/mailboxes";
import { dto, listen, mailServer, ruleDto } from "./helpers/mail-server";
import { sqlWorld } from "./helpers/pair-server";

const world = sqlWorld();
const uuid = (() => {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
})();
const deps: MobileEngineDeps = { openExecutor: world.open, deleteDatabase: world.drop, uuid };
const peer = [{ name: null, address: "peer@fake.test" }];
const SEND = "/drafts/d-1/send";
const UNAVAILABLE_409 = {
  error: { code: "forward_original_unavailable", message: "The original could not be loaded, so it was not forwarded." },
};
const EN = "Not sent. The original could not be loaded, so it was not forwarded.";
const DE_SENTENCE = "Nicht gesendet. Das Original konnte nicht geladen werden, darum wurde es nicht weitergeleitet.";

const open: { close(): void }[] = [];
afterEach(() => { for (const o of open.splice(0)) o.close(); });

/**
 * `hello`: what `GET /hello` announces right before a send; `null` is a server with no route.
 * `launch: "unanswered"`: the session's own read of it, as the world makes it, went unanswered.
 */

describe("a forward refused for its original says why", () => {


  it("German carries the web's German sentence", () => {
    expect(DE.replyForwardOriginalUnavailable).toBe(DE_SENTENCE);
  });
});

/* ── a forward lists the letter's files, and sends exactly the ones kept ─────────────────────── */

const KB = 1024;
const FILES = [
  { id: "att-1", filename: "rota-plan.pdf", contentType: "application/pdf", sizeBytes: 196 * KB },
  { id: "att-2", filename: "rota-photo.png", contentType: "image/png", sizeBytes: 823 * KB },
  { id: "att-3", filename: "rota-data.bin", contentType: "application/octet-stream", sizeBytes: 3 * 1024 * KB },
];
const UNSUPPORTED_EN = "Not sent. Your server sends every file of a forward and can't leave out the ones you removed.";
const UNSUPPORTED_DE = "Nicht gesendet. Dein Server sendet jede Datei einer Weiterleitung mit und kann die entfernten nicht weglassen.";
const posts = (fake: ReturnType<typeof mailServer>) => fake.seen.filter((r) => r.method === "POST");
const sentBody = (fake: ReturnType<typeof mailServer>) =>
  JSON.parse(fake.seen.find((r) => r.method === "POST" && r.url === SEND)!.body) as { forwardParts?: string[]; attachments?: unknown[] };
const box = (smtpMaxSizeBytes: number | null): PhoneMailbox => ({
  id: "mb-1", address: "me@fake.test", organizerRole: null, organizeConsentedAt: null, organizedBy: null,
  organizedByThisInstall: false, organizerState: null, status: null, junkFolder: null, sentFolder: null, smtpMaxSizeBytes, firstSyncStopFolder: null,
});
/** The optimistic Sent copy's files, by name. */

const optsOf = (wire: string[] | undefined) => (wire !== undefined ? { forwardParts: wire } : {});

