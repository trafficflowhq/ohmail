import type { EngineMessage } from "@ohmail/wire";
import { afterEach, describe, expect, it } from "vitest";
import { HttpAdapter, OhmailEngine, type SyncResponse } from "../src/index.js";

/**
 * A LETTER PUT OFF AND TAKEN BACK WHILE THE FEED IS SLOW. Later, Park and Resurface are confirmed on the server's word;
 * the feed is asked in the background, so the press that takes one back goes out at once. The act stays on screen until
 * a drain that began after the answer has carried its rows, and what the feed says then is what stands.
 */

const AT = "2026-10-01T09:00:00.000Z";
const LETTER = {
  id: "m1", mailboxId: "mb", threadId: "t1", folder: "INBOX", subject: "Two books", unread: false, sentAt: AT, updatedAt: AT,
  from: { address: "ada@studio.example", name: "Ada" }, to: [], cc: [], labels: [], triage: null,
} as unknown as EngineMessage;
const state = (word: string) => ({ messageId: "m1", state: word, bubbleUpAt: null, updatedAt: AT });

describe("a letter put off and taken back while the feed is slow", () => {
  const held: (() => void)[] = [];
  afterEach(() => { for (const release of held.splice(0)) release(); });

  async function started() {
    const log: { type: string; op: "create" | "update"; id: string; seq: number; updatedAt: string; entity: unknown }[] = [
      { type: "message", op: "create", id: "m1", seq: 1, updatedAt: AT, entity: LETTER },
    ];
    const asked = { sync: 0, triage: [] as string[] };
    let feed: "quick" | "slow" | "down" = "quick";
    /** What the server records of an act, from this app or from another device. */
    const record = (word: string) => {
      const seq = log.at(-1)!.seq + 1;
      log.push({ type: "message_state", op: "update", id: "row-1", seq, updatedAt: AT, entity: state(word) });
      log.push({
        type: "message", op: "update", id: "m1", seq: seq + 1, updatedAt: AT,
        entity: { ...LETTER, triage: word === "none" ? null : state(word) },
      });
    };
    const json = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
    let elsewhere: string | null = null;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname === "/sync") {
        asked.sync += 1;
        if (feed === "down") return json({ error: { code: "unavailable", message: "later" } }, 503);
        const rows = log.filter((row) => row.seq > Number(url.searchParams.get("since") ?? 0));
        const cursor = String(log.at(-1)!.seq);
        if (feed === "slow") await new Promise<void>((resolve) => { held.push(resolve); });
        return json({
          changes: { creates: rows.filter((row) => row.op === "create"), updates: rows.filter((row) => row.op === "update"), moves: [], deletes: [] },
          cursor, hasMore: false, serverTime: AT,
        } as unknown as SyncResponse);
      }
      if (url.pathname === "/messages/m1/triage") {
        const word = (JSON.parse(String(init?.body)) as { state: string }).state;
        asked.triage.push(word);
        record(word);
        if (elsewhere !== null) record(elsewhere);
        return json(state(word));
      }
      return json({}, 404);
    }) as unknown as typeof globalThis.fetch;
    const engine = new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "https://door.test", fetch: fetchImpl }) } as never);
    await engine.start();
    return {
      engine, asked,
      feedIs: (word: typeof feed) => { feed = word; },
      thenElsewhere: (word: string) => { elsewhere = word; },
      put: (word: "reply_later" | "parked" | "none") =>
        engine.mutate({ kind: "triage_set", messageId: "m1", state: word }),
      shows: () => (engine.read().get("message", "m1") as EngineMessage | undefined)?.triage?.state ?? "none",
    };
  }
  const soon = <T>(work: Promise<T>): Promise<T | "waits"> =>
    Promise.race([work, new Promise<"waits">((resolve) => { setTimeout(() => resolve("waits"), 300); })]);
  const release = () => { for (const go of held.splice(0)) go(); };

  it("sends the second press while the feed still owes the first one's rows, and shows each at once", async () => {
    const { asked, feedIs, put, shows } = await started();
    const before = asked.sync;
    feedIs("slow");
    expect(await soon(put("reply_later"))).toMatchObject({ status: "confirmed" });
    expect(shows()).toBe("reply_later");
    expect(await soon(put("none"))).toMatchObject({ status: "confirmed" });
    expect([asked.triage, shows()]).toEqual([["reply_later", "none"], "none"]);
    expect(asked.sync, "the feed was asked in the background").toBeGreaterThan(before);
    // The rows of the first press arrive late: they never come to light over the second.
    feedIs("quick");
    release();
    await expect.poll(async () => { await Promise.resolve(); return shows(); }).toBe("none");
  });

  it("never lets the first press's late rows bring the letter back into Later, and the next press puts it off again", async () => {
    const { engine, asked, feedIs, put, shows } = await started();
    feedIs("slow");
    await put("reply_later");
    await expect.poll(() => held.length).toBe(1);
    await put("none");
    // The first press's rows arrive, under the server's own row id. The second one's are still owed.
    held.shift()!();
    await expect.poll(() => held.length).toBe(1);
    expect(shows()).toBe("none");
    expect(engine.read().list<{ messageId: string }>("message_state")).toEqual([]);
    feedIs("down");
    release();
    expect(await soon(put("reply_later"))).toMatchObject({ status: "confirmed" });
    expect([asked.triage, shows()]).toEqual([["reply_later", "none", "reply_later"], "reply_later"]);
    expect(engine.read().list<{ messageId: string }>("message_state")).toHaveLength(1);
  });

  it("keeps the act on screen while the feed fails, and lets the next good drain settle it", async () => {
    const { engine, feedIs, put, shows } = await started();
    feedIs("down");
    expect(await soon(put("parked"))).toMatchObject({ status: "confirmed" });
    expect(shows()).toBe("parked");
    feedIs("quick");
    await engine.syncOnce();
    expect(shows()).toBe("parked");
  });

  it("lets the feed have the last word over another device's newer decision", async () => {
    const { engine, put, shows, thenElsewhere } = await started();
    thenElsewhere("resurfaced");
    expect(await soon(put("reply_later"))).toMatchObject({ status: "confirmed" });
    // The drain the press asked for, and the three a row that disagrees stays masked for.
    for (let drain = 0; drain < 4; drain++) await engine.syncOnce();
    expect(shows()).toBe("resurfaced");
  });
});
