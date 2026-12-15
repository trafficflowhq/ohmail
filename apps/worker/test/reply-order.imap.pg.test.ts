import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { mailboxes, messages } from "@trafficflow/db";
import { runMigrations } from "@trafficflow/db/admin";
import { ImapAdapter } from "@trafficflow/core/adapters/imap";
import { DrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { UNMETERED_STORAGE_CAP } from "@trafficflow/core/mail";
import { runSyncCycle } from "@ohmail/organizer/sync";
import { DB_URL, imapCfg, makeHarness, rawClient } from "../../../packages/organizer/test/_workerenv.js";
import { FIXTURE_DOOR, FIXTURE_LEASE } from "../../../packages/organizer/test/_door.js";

let h: Awaited<ReturnType<typeof makeHarness>>;
const boxes: Array<{
  adapter: ImapAdapter;
  client: Awaited<ReturnType<typeof rawClient>>;
  mailboxId: string;
  me: string;
}> = [];
beforeAll(async () => {
  await runMigrations(DB_URL);
  h = await makeHarness();
  for (let i = 0; i < 8; i++) {
    const cfg = i ? imapCfg() : h.cfg;
    const me = cfg.auth.user;
    const client = await rawClient(cfg);
    await client.mailboxCreate("Sent Messages");
    const adapter = i ? new ImapAdapter(cfg) : h.adapter;
    const mailboxId = i
      ? (
          await h.db
            .insert(mailboxes)
            .values({
              accountId: h.accountId,
              provider: "imap",
              address: me,
            })
            .returning()
        )[0]!.id
      : h.mailboxId;
    boxes.push({ client, adapter, me, mailboxId });
    if (i) await adapter.connect();
    await adapter.ensureFolders(FIXTURE_DOOR);
  }
});
afterAll(async () => {
  for (const box of boxes) {
    await box.adapter.close();
    await box.client.logout();
  }
});

function chain() {
  const id = () => randomUUID() + "@" + h.cfg.sentDomain;
  const ids = [id(), id(), id()];
  const peer = id();
  async function deliver(i: number) {
    const sent = i === 2;
    const { client, adapter, me, mailboxId } = boxes[sent ? 7 : 0]!;
    await client.append(
      sent ? "Sent Messages" : "INBOX",
      [
        "Message-ID: <" + ids[i] + ">",
        "From: " + (sent ? me : peer),
        "To: " + (sent ? peer : me),
        "Subject: Part " + i,
        ...(i ? ["In-Reply-To: <" + ids[i - 1] + ">", "References: <" + ids[i - 1] + ">"] : []),
        "",
        "A reply",
      ].join("\r\n"),
    );
    await runSyncCycle({
      repo: h.repo,
      adapter,
      accountId: h.accountId,
      mailboxId,
      storageCap: UNMETERED_STORAGE_CAP,
      writeAuthority: FIXTURE_LEASE,
    });
  }
  async function joined() {
    const rows = await h.db
      .select()
      .from(messages)
      .where(and(eq(messages.accountId, h.accountId), inArray(messages.messageIdHeader, ids)));
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.threadId !== null)).toBe(true);
    expect(new Set(rows.map((r) => r.threadId)).size).toBe(1);
  }
  return { deliver, joined };
}

it.each(["021", "201", "210"])(
  "joins a late parent immediately in order %s",
  async (order) => {
    const c = chain();
    for (const index of order) await c.deliver(Number(index));
    await c.joined();
  },
  40000,
);

it("serializes every arrival order across the first and eighth mailboxes", async () => {
  const lock = vi.spyOn(DrizzleRepo.prototype, "lockAccountThreadStructure");
  try {
    for (const order of ["012", "102", "120", "021", "201", "210"]) {
      const c = chain();
      for (const index of order) await c.deliver(Number(index));
      await c.joined();
    }
    expect(lock).toHaveBeenCalledWith(h.accountId, expect.any(String));
  } finally {
    lock.mockRestore();
  }
}, 90000);

it("holds a second ingest before either can miss the other's uncommitted row", async () => {
  const c = chain();
  await c.deliver(0);
  const proto = DrizzleRepo.prototype;
  const body = proto.insertMessageBody,
    read = proto.findThreadParent,
    lock = proto.lockAccountThreadStructure;
  const held = vi.spyOn(proto, "insertMessageBody").mockImplementation(function (id, b, ...args) {
    return body.call(this, id, { ...b, withheld: "too_large" }, ...args);
  });
  const first = Promise.withResolvers<void>(),
    second = Promise.withResolvers<void>();
  let reads = 0,
    attempts = 0;
  const writers = new Set();
  const enter = vi.spyOn(proto, "lockAccountThreadStructure").mockImplementation(async function (...args) {
    writers.add(this);
    attempts = writers.size;
    if (attempts === 2) second.resolve();
    return lock.apply(this, args);
  });
  const lookup = vi.spyOn(proto, "findThreadParent").mockImplementation(async function (...args) {
    const hit = await read.apply(this, args);
    if (++reads === 1) {
      first.resolve();
      await second.promise;
    } else second.resolve();
    return hit;
  });
  try {
    const child = c.deliver(2);
    await first.promise;
    await Promise.all([child, c.deliver(1)]);
    await c.joined();
    expect(attempts).toBeGreaterThanOrEqual(2);
  } finally {
    held.mockRestore();
    enter.mockRestore();
    lookup.mockRestore();
  }
}, 40000);
