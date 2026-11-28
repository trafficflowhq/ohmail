import { expect, it } from "vitest";
import { MutationRejectedError, OhmailEngine, type EngineLocks, type MirrorRecord } from "@ohmail/client-engine";
import type { EngineMutation } from "@ohmail/wire";
import { WindowOutboxStore, type OutboxFetch } from "../src/window-outbox-store.js";

const scope = "desktop-account";
const send = {
  kind: "mail_send", inReplyTo: null, body: "The words that must arrive", subject: "A message",
  mailboxId: "mailbox", to: [{ name: null, address: "reader" + String.fromCharCode(64) + "example.invalid" }],
} as unknown as EngineMutation;

it("delivers a closed companion's offline send from the running main window under the same key", async () => {
  const rows = new Map<string, MirrorRecord>();
  const door: OutboxFetch = async (_, init) => {
    const request = init as { method: string; body?: string };
    if (request.method === "GET") return Response.json({ rows: [...rows.values()] });
    const write = JSON.parse(request.body!) as { puts: MirrorRecord[]; deletes: MirrorRecord[] };
    for (const row of write.puts) rows.set(row.id, row);
    for (const row of write.deletes) rows.delete(row.id);
    return new Response(null, { status: 204 });
  };
  const held = new Set<string>();
  const locks: EngineLocks = {
    async request(name, _, callback) {
      held.add(name);
      try { return await callback({ name }); }
      finally { held.delete(name); }
    },
    async query() { return { held: [...held].map((name) => ({ name })) }; },
  };
  const delivered: string[] = [];
  let connected = false;
  const adapter = {
    sync: async () => ({ cursor: "1", serverTime: new Date().toISOString(), hasMore: false, changes: { creates: [], updates: [], moves: [], deletes: [] } }),
    fetchBody: async () => null,
    async mutate(_: EngineMutation, { idempotencyKey }: { idempotencyKey: string }) {
      if (!connected) throw new MutationRejectedError("offline", { code: "network", retryable: true });
      delivered.push(idempotencyKey);
      return { changes: [], seq: null };
    },
  };
  const make = (restore: boolean) => new OhmailEngine({
    adapter: adapter as never, locks,
    store: new WindowOutboxStore({ scope, write: door, restore, shared: { lock: (run) => run(), owners: async () => new Set(held) } }),
  });
  const main = make(true);
  const companion = make(false);
  try {
    await main.start();
    await companion.start();
    const result = await companion.mutate(send);
    expect(result.status).toBe("queued");
    expect(rows.size).toBe(1);
    companion.dispose();
    await Promise.resolve();
    connected = true;
    await main.syncOnce();
    expect(delivered).toEqual([result.key]);
    expect(rows.size).toBe(0);
    await main.flushPending();
    expect(delivered).toEqual([result.key]);
  } finally {
    companion.dispose();
    main.dispose();
  }
});
