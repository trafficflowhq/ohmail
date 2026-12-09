/**
 * AN EDITED RE-PRESS DELIVERS THE EDITED WORDS (REPRESS-WITH-EDITED-WORDS-SENDS-THE-EARLIER-ONES),
 * unless a send already holds the row; then ONE sentence says the earlier words went. A resumed key
 * whose words differ from the row's (`fingerprintForKey`) PUTs them first, and the answer decides
 * the sentence: `draft` took them, 409 or a non-draft echo kept the earlier ones (`earlierWordsKept`).
 * Each road reads what was DELIVERED (the row's words when the server reserved), the PUTs, the sentence.
 * Mutations, each named at its case: the compare, the transport arm, the PUT-path row report, the
 * overlay gate, superseded-on-confirm.
 */
import type { EngineMutation } from "@ohmail/wire";
import { afterEach, describe, expect, it } from "vitest";
import { EDIT_OWN_REFUSALS, HttpAdapter, type EntityReader } from "@ohmail/client-engine";
import { bootEngine, LOCAL_ENGINE_ORIGIN, type LocalEngineDoor, type MobileEngineDeps } from "../src/engine/boot";
import { installNetworkReader, networkNow, type NetworkReader } from "../src/net/network-door";
import { Copy } from "../src/copy";
import { sayArg } from "../src/refusal";
import { dto, listen, mailServer } from "./helpers/mail-server";
import { sqlWorld } from "./helpers/pair-server";

const uuid = (() => {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
})();

afterEach(() => { installNetworkReader(null); });

function networkSwitch(): { reader: NetworkReader; set(s: "online" | "offline"): void } {
  let state: "online" | "offline" = "online";
  const listeners = new Set<(r: unknown) => void>();
  return {
    reader: { read: () => state, subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l); }; } },
    set(s) { state = s; for (const l of [...listeners]) l(s); },
  };
}

/**
 * One phone on the local door. Offline, the send step answers the unreachable 409 without reaching
 * the server. `loseNextAnswers(n)` lets n sends reach the server and drops their answers;
 * `dropNextPut()` fails the next PUT in transport without reaching the server. `wire` records each
 * send with the row's words at the moment the server took the request.
 */

/** The words each DELIVERY carried: the row's words when the server took the key's first send. */
/** Every Sent copy the mirror shows, as text, so a copy carrying the edited words can be found. */
const replySent = sayArg(Copy.replySent);
const earlierWent = sayArg(Copy.replyEarlierWent);
const alreadyWent = sayArg(Copy.unsavedSendAlreadyWent);
const EARLIER = "Reply to Ada.";
const EDITED = "Reply to Ada, with the figures.";


/** Control 2's two field cases: a change outside the plain body still earns the earlier-went sentence. */

/**
 * Control 5, THE SAVE-FIRST RACE: the re-press's save lands before the first send is reserved, so the
 * reservation reads the EDITED words, and "Reply sent." is true. One engine serializes its sends
 * and cannot reach this order, so it is driven on the adapter, as two surfaces sharing one key
 * would. The deleted mark said "the earlier words went" here.
 */

/**
 * HIGH-1: a resumed key's save that is not answered — a 503, a 502,
 * a 429, a 200 that does not parse — re-queues under the same key and sends nothing; the next flush
 * saves and the one reservation answers. Mutation: the old guard path (no re-queue) → the press reads
 * failed, the key is forgotten, and the natural retry delivers a second message.
 */
describe("a resumed save that is not answered keeps its key", () => {
  const busy = JSON.stringify({ error: { code: "db_busy", message: "busy" } });
  for (const [what, status, body] of [
    ["503 db_busy", 503, busy],
    ["502", 502, "<html>bad gateway</html>"],
    ["429", 429, JSON.stringify({ error: { code: "rate_limited", message: "slow down" } })],
    ["an unparseable 200", 200, "{not json"],
  ] as const) {
  }

  it("the edit's own refusals are exactly the three the server raises from the patch", () => {
    // The same list `drafts-sent-words-frozen.test.ts` proves each of on a sent row.
    expect([...EDIT_OWN_REFUSALS].sort()).toEqual(["400 validation_failed", "413 draft_too_large", "413 payload_too_large"]);
  });

  /**
   * MEDIUM-B (VERIFY-026): the edit's own refusal on a resumed key whose earlier words WENT. The
   * server validates the patch before it reads the row, so a sent row answers it too; the adapter reads
   * the row first and, past `draft`, settles the key as the earlier words: the press says they went and
   * the composer closes on "sent", so no corrected press over a refused one exists to deliver a second
   * message. Mutation: throw the refusal without reading → "Sending didn't work" about a delivered reply,
   * the key dropped, and the next press delivers twice.
   */
  const FIXED = "Reply to Ada, figures attached.";
  for (const [what, status, code] of [
    ["400 validation_failed", 400, "validation_failed"],
    ["413 draft_too_large", 413, "draft_too_large"],
    ["413 payload_too_large", 413, "payload_too_large"],
  ] as const) {
  }

  /* Over a restart the edited press never resumes the restored key (held by no sheet), so its sent row
     is never written: the edit goes as a reply of its own, and the key replays as it stood. */

  /** The other half: over a row still a draft nothing went, so the refusal is true and is said. */
});

/**
 * MEDIUM-1: an unchanged replay over a sent row is not told its newer text was kept back. With no
 * fingerprint known, the flag needs the echo's revision to have MOVED (the server rewrote the row).
 * Mutation: the 200-over-a-sent-row arm without the revision compare → both unchanged replays read the flag.
 */
describe("an unchanged replay over a sent row", () => {
  const ADA = { kind: "mail_send" as const, inReplyTo: "m-1", subject: "Re: Invoice 12", body: EARLIER, mailboxId: "mb-1", to: [{ name: null, address: "ada@fake.test" }] };
  async function server() {
    const fake = mailServer();
    const origin = await listen(fake.server);
    fake.addMessage(dto("m-1", { subject: "Invoice 12", from: { name: "Ada", address: "ada@fake.test" } }));
    const adapter = () => new HttpAdapter({ baseUrl: origin, fetch: fetch as never, getCookie: () => null });
    const draft = async () => String(((await (await fetch(`${origin}/drafts`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ mailboxId: "mb-1", inReplyToMessageId: "m-1", subject: "Re: Invoice 12", body: "", to: [] }),
    })).json()) as { id: unknown }).id);
    return { fake, adapter, draft };
  }
  const flagged = (o: unknown) => (o as { earlierWordsKept?: unknown }).earlierWordsKept === true;

  it("a 0.25.x record (row and revision, no fingerprint) replayed with the same words: no flag", async () => {
    const { fake, adapter, draft } = await server();
    const m = { ...ADA, draftId: await draft() } as EngineMutation;
    let row: { id: string; revision: string | null } | null = null;
    await adapter().mutate(m, { idempotencyKey: "k-p2", onDraftRow: async (r) => { row = { id: r.id, revision: r.revision }; } });
    const o = await adapter().mutate(m, { idempotencyKey: "k-p2", createdRow: row! });
    expect({ flag: flagged(o), deliveries: fake.deliveries().length, revision: typeof row!.revision })
      .toEqual({ flag: false, deliveries: 1, revision: "string" });
    fake.server.close();
  }, 60_000);

  it("CONTROL — the same record over an older server that rewrote the row with other words: the flag", async () => {
    const { fake, adapter, draft } = await server();
    fake.unbeltedSentRows();
    const m = { ...ADA, draftId: await draft() } as EngineMutation;
    let row: { id: string; revision: string | null } | null = null;
    await adapter().mutate(m, { idempotencyKey: "k-p2c", onDraftRow: async (r) => { row = { id: r.id, revision: r.revision }; } });
    const o = await adapter().mutate({ ...m, body: EDITED } as EngineMutation, { idempotencyKey: "k-p2c", createdRow: row! });
    expect({ flag: flagged(o), deliveries: fake.deliveries().length }).toEqual({ flag: true, deliveries: 1 });
    fake.server.close();
  }, 60_000);

  it("a 0.25.x autosaved reply restored with no row record, the same words: no flag", async () => {
    const { fake, adapter, draft } = await server();
    const m = { ...ADA, draftId: await draft() } as EngineMutation;
    await adapter().mutate(m, { idempotencyKey: "k-p3" });
    const o = await adapter().mutate(m, { idempotencyKey: "k-p3" });
    expect({ flag: flagged(o), deliveries: fake.deliveries().length }).toEqual({ flag: false, deliveries: 1 });
    fake.server.close();
  }, 60_000);
});

/**
 * LOW-2: the withdraw handoff, behaviourally. The older send confirms while the newer press waits
 * behind it and goes silent; Cancel on the newer press then hands the older's confirmation over, said
 * as the earlier words. Mutation: drop the handoff in `withdrawQueued` → nothing speaks for the key.
 */
