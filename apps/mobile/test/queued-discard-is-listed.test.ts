/** The phone keeps a waiting discard at its draft and a refused move at its letter.
 * These requests go through the phone engine against an invented, paired loopback account. */
import type { EngineMutation } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import {
  HttpAdapter, MemoryMirrorStore, OhmailEngine, OUTBOX_HOLD_CEILING_MS, OUTBOX_ENTRY_VERSION, OUTBOX_ABANDONED_TYPE,
} from "@ohmail/client-engine";
import { BearerManagerRN } from "../src/net/bearer";
import { Copy } from "../src/copy";
import { sayArg } from "../src/refusal";
import { bootEngine, type MobileEngineDeps } from "../src/engine/boot";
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


/** The discard, pressed while the account answers 503: queued, and toasted once. */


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



