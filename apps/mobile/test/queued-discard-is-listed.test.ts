/** The phone keeps a waiting discard at its draft and a refused move at its letter.
 * These requests go through the phone engine against an invented, paired loopback account. */
import { changesForLetter } from "../src/ui/item-change";
import type { EngineMutation } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import {
  HttpAdapter, MemoryMirrorStore, OhmailEngine, OUTBOX_HOLD_CEILING_MS, OUTBOX_ENTRY_VERSION, OUTBOX_ABANDONED_TYPE,
} from "@ohmail/client-engine";
import { BearerManagerRN } from "../src/net/bearer";
import { Copy } from "../src/copy";
import { sayArg } from "../src/refusal";
import { bootEngine, type MobileEngineDeps } from "../src/engine/boot";
import { flushQueued, liveActions, liveDrafts, retryAfterDrain } from "../src/state/live";
import { dto, listen, mailServer } from "./helpers/mail-server";
import { sqlWorld } from "./helpers/pair-server";

const world = sqlWorld();
const uuid = (() => {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
})();
const deps: MobileEngineDeps = { openExecutor: world.open, deleteDatabase: world.drop, uuid };

const draftRow = {
  id: "d-1", mailboxId: "mb-1", threadId: null, inReplyToMessageId: null,
  subject: "Invoice 12", body: "the only copy", to: [{ name: "Ada", address: "ada@fake.test" }],
  cc: [], bcc: [], rationale: null, status: "draft",
  createdAt: "2026-09-01T09:00:00.000Z", updatedAt: new Date().toISOString(),
};

async function scene() {
  const fake = mailServer();
  const origin = await listen(fake.server);
  fake.addMessage(dto("m1"));
  fake.addDraft(draftRow as never);
  const boot = await bootEngine(deps, { origin, token: "tok-1", accountId: "acct-1" });
  if (boot.kind !== "ready") throw new Error("boot refused");
  await boot.verifyIdentity();
  await boot.engine.start();
  const toasts: string[] = [];
  const actions = liveActions({ engine: boot.engine, toast: (m) => toasts.push(sayArg(m)), uuid, zone: "UTC" });
  const inDrafts = () => liveDrafts(boot.engine.read(), { now: new Date(), zone: "UTC", locale: "en" }).map((r) => r.id);
  const deletes = () => fake.seen.filter((r) => r.method === "DELETE" && r.url === "/drafts/d-1").length;
  const close = () => { boot.store.close(); fake.server.close(); };
  return { fake, origin, ...boot, actions, toasts, inDrafts, deletes, close };
}

/** The discard, pressed while the account answers 503: queued, and toasted once. */
async function discardUnreachable(live: Awaited<ReturnType<typeof scene>>) {
  live.fake.failNextStatus("DELETE", "/drafts/d-1", 503);
  expect(await live.actions.draftDiscard("d-1")).toBe("queued");
  expect(live.toasts).toEqual([Copy.draftsDiscardQueued]);
}

describe("a draft discard that could not reach the account, on the phone", () => {
  it("keeps the pending discard available to its item while the original draft remains on the server", async () => {
    const live = await scene();
    await discardUnreachable(live);
    expect(live.inDrafts(), "the discard's paint left the draft in Drafts").toEqual([]);
    expect(live.fake.draftRows().map((r) => r.id), "the server lost the draft to a request that failed").toEqual(["d-1"]);
    const listed = live.engine.queuedDiscards();
    expect(
      listed.map((q) => [q.mutation.kind, (q.mutation as { draftId?: string }).draftId]),
      "the queued discard is on the outbox and listed nowhere on the phone",
    ).toEqual([["draft_discard", "d-1"]]);
    expect(live.engine.abandoned()).toEqual([]);
    live.close();
  });

  it("Try again with the account back deletes it: 204, the row leaves, no draft on the server", async () => {
    const live = await scene();
    await discardUnreachable(live);
    const [row] = live.engine.queuedDiscards();
    const res = await live.actions.retryQueued(row!.id);
    expect(res?.status, "Try again did not send the waiting discard").toBe("confirmed");
    expect(live.deletes()).toBe(2);
    expect(live.engine.queuedDiscards()).toEqual([]);
    expect(live.fake.draftRows()).toEqual([]);
    live.close();
  });

  it("Discard withdraws it: the draft is back in Drafts and on the server, and a relaunch sends nothing", async () => {
    const live = await scene();
    await discardUnreachable(live);
    const [row] = live.engine.queuedDiscards();
    expect(await live.actions.discardQueued(row!.key), "Discard did not withdraw the waiting discard").toBe("withdrawn");
    expect(live.engine.queuedDiscards()).toEqual([]);
    expect(live.inDrafts(), "the withdrawn discard left the draft out of Drafts").toEqual(["d-1"]);
    live.store.close();

    const again = await bootEngine(deps, { origin: live.origin, token: "tok-1", accountId: "acct-1" });
    if (again.kind !== "ready") throw new Error("boot refused");
    await again.verifyIdentity();
    await again.engine.start();
    await flushQueued(again.engine, liveActions({ engine: again.engine, toast: () => undefined, zone: "UTC" }).releaseConfirmed);
    expect(live.deletes(), "a relaunch sent the discard the person withdrew").toBe(1);
    expect(live.fake.draftRows().map((r) => r.id)).toEqual(["d-1"]);
    again.store.close();
    live.fake.server.close();
  });

  it("Try again on a row the drain already took answers null, and nothing throws", async () => {
    const live = await scene();
    expect(await live.actions.retryQueued("no-such-entry")).toBeNull();
    live.close();
  });
});

/* THE ROTATION OUTLASTS THE OUTBOX'S CEILING. A discard meets a lapsed access token and the bearer
   holds it until its rotation lands, which has no deadline. Past the ceiling the discard is back on
   the queue and the draft offers Discard; once the rotation lands the bearer must not send it, since
   DELETE /drafts/:id is for good. The real bearer and HTTP adapter over a fake server, the phone's
   host-owned replay. Mutation watched red: the replay without its check. */
describe("a discard the bearer holds across a rotation past the outbox's ceiling", () => {
  it("Discard is true: the rotation's replay never deletes the draft the person kept", async () => {
    const origin = "https://phone.test";
    let honoured: string | null = "acc-1";
    let land!: () => void;
    const landed = new Promise<void>((r) => { land = r; });
    let deletes = 0;
    let deleted = false;
    const answer = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const fetchImpl = async (url: string, init?: unknown): Promise<Response> => {
      const i = (init ?? {}) as { method?: string; headers?: Record<string, string> };
      if (url.endsWith("/auth/refresh")) {
        await landed;
        honoured = "acc-2";
        return answer(200, { tokens: { accessToken: "acc-2", refreshToken: "ref-2" } });
      }
      if (i.method === "DELETE") deletes += 1;
      if (i.headers?.authorization !== `Bearer ${honoured}`) {
        return answer(401, { error: { code: "unauthorized", message: "authentication required" } });
      }
      if (i.method === "DELETE") { deleted = true; return new Response(null, { status: 204 }); }
      if (!url.includes("/sync?")) return answer(404, { error: { code: "not_found", message: "no route" } });
      const creates = [{ type: "draft", id: "d-1", op: "create", seq: 1, updatedAt: draftRow.updatedAt, entity: draftRow }];
      return answer(200, { changes: { creates, updates: [], moves: [], deletes: [] }, cursor: "1", hasMore: false, serverTime: draftRow.updatedAt });
    };
    const bearer = new BearerManagerRN({
      origin, accessToken: "acc-1", refreshToken: "ref-1", fetchImpl,
      vault: { save: async () => "landed", clear: async () => "landed", armAttempt: async () => "landed", oweSignOut: async () => false },
    });
    const store = new MemoryMirrorStore();
    await store.load();
    const engine = new OhmailEngine({
      adapter: new HttpAdapter({ baseUrl: origin, fetch: bearer.fetch, headers: () => bearer.headers(), getCookie: () => null }),
      store, outboxAutoReplay: false,
    });
    await engine.start();
    vi.useFakeTimers();
    try {
      honoured = null; // the access token lapsed: only the rotation's answer is honoured now
      const press = engine.mutate({ kind: "draft_discard", draftId: "d-1" } as EngineMutation);
      await vi.advanceTimersByTimeAsync(OUTBOX_HOLD_CEILING_MS + 5_000);
      const { key } = await press;
      expect(engine.queuedDiscards().map((q) => q.key), "the discard the ceiling ended is not listed").toEqual([key]);
      expect(await engine.withdrawQueued(key), "Discard did not withdraw the waiting discard").toBe("withdrawn");
      land();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(deletes, "the rotation's replay sent the discard the person withdrew").toBe(1);
      expect(deleted, "the draft the person kept was deleted on the server").toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a letter change the paired account refuses", () => {
  it.each(["retry", "discard"] as const)("keeps the refusal at the letter until %s", async (choice) => {
    const live = await scene();
    try {
      const path = "/messages/m1/move";
      const posts = () => live.fake.seen.filter((r) => r.method === "POST" && r.url === path).length;
      live.fake.failNextStatus("POST", path, 422);
      const result = await live.engine.mutate({ kind: "move", messageId: "m1", folder: "ohmail/Receipts" });
      expect(result.status).toBe("rolled_back");
      const [refusal] = live.engine.abandoned();
      expect(refusal).toMatchObject({ id: result.id, retryable: false, mutation: { messageId: "m1" } });
      expect(live.engine.read().get<{ folder: string }>("message", "m1")?.folder).toBe("INBOX");
      if (choice === "retry") {
        expect((await live.actions.retryAbandoned(refusal!.id)).status).toBe("confirmed");
        expect(posts()).toBe(2);
      } else {
        await live.actions.discardAbandoned(refusal!.id);
        expect(live.engine.read().get<{ folder: string }>("message", "m1")?.folder).toBe("INBOX");
        expect(posts()).toBe(1);
      }
      expect(live.engine.abandoned()).toEqual([]);
    } finally {
      live.close();
    }
  });
});


it("recovers a previously exhausted move on the next drain without an item notice", async () => {
  const live = await scene();
  try {
    const key = uuid();
    await live.store.commitLocal([{ type: OUTBOX_ABANDONED_TYPE, id: key, entity: {
      v: OUTBOX_ENTRY_VERSION, id: key, key, at: Date.now(), n: 1, attempts: 3,
      mutation: { kind: "move", messageId: "m1", folder: "ohmail/Receipts" },
      lastError: { code: "internal", status: 503, message: "" },
    } }], []);
    const rows = live.engine.abandoned();
    expect(rows).toHaveLength(1);
    expect(changesForLetter(rows, ["m1"])).toEqual([]);
    const attempted = new Set<string>();
    await Promise.all([retryAfterDrain(rows, attempted, live.actions), retryAfterDrain(rows, attempted, live.actions)]);
    expect(live.fake.seen.filter(r => r.method === "POST" && r.url === "/messages/m1/move")).toHaveLength(1);
    expect(live.engine.abandoned()).toEqual([]);
    expect(live.engine.read().get<{folder: string}>("message", "m1")?.folder).toBe("ohmail/Receipts");
  } finally { live.close(); }
});
