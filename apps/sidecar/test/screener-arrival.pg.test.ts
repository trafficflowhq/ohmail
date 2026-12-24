import { randomUUID } from "node:crypto";
import { and, count, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  consentPartition,
  flattenResponse,
  MemoryMirrorStore,
  noticeSampleOf,
  ohboxView,
  presentationReader,
} from "@ohmail/client-engine";
import { runSyncCycle } from "@ohmail/organizer/sync";
import type { MessageDTO } from "@ohmail/wire";
import { makeDrizzleRepo, type DrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { UNMETERED_STORAGE_CAP } from "@trafficflow/core/mail";
import { accounts, folderState, mailboxes, messages } from "@trafficflow/db";
import { runMigrations } from "@trafficflow/db/admin";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { pgTestUrl } from "@trafficflow/db/testing";
import { dbFor, messageService, syncService, type ServiceContext } from "@trafficflow/services";
import { newForYouFilters } from "../../../packages/services/src/message-service.js";
import { FIXTURE_LEASE } from "../../../packages/organizer/test/_door.js";
import { FakeAdapterFleet } from "../../../packages/organizer/test/_fakeadapter.js";

const url = pgTestUrl(import.meta.url);
const owned = makeOwnedDb(url);
const db = owned.db;

describe("Screener placement on arrival", () => {
  beforeAll(() => runMigrations(url));
  afterAll(() => owned.close());

  it("publishes the first contact only at the gate and the known sender straight to the Ohbox", async () => {
    const accountId = randomUUID();
    const now = new Date();
    const unknownSubject = "Confirm your new account";
    const knownSubject = "Plans for tomorrow";
    const knownSender = "friend@known.test";
    await db.insert(accounts).values({ id: accountId, name: "Arrival test" });
    const [{ id: mailboxId }] = await db
      .insert(mailboxes)
      .values({
        accountId,
        address: "me@mailbox.test",
        provider: "imap",
      })
      .returning({ id: mailboxes.id });
    const ctx: ServiceContext = {
      db: dbFor(db, accountId),
      accountId,
      userId: null,
      now: () => now,
      requestId: "arrival",
    };
    const repo = makeDrizzleRepo(db as never);
    await repo.upsertContacts(accountId, [knownSender], "person");

    const mirror = new MemoryMirrorStore();
    await mirror.commitLocal(
      [
        {
          type: "screener_waiting",
          id: "page",
          entity: { id: "page", kind: "page", total: 0, rows: 0, ask: 1, nextCursor: null, inFlight: [] },
        },
      ],
      [],
    );
    const capture = async () => ({
      ohbox: (await messageService.list(ctx, { view: "new_for_you" })).items.map((m) => m.subject),
      count: (
        await ctx.db
          .select({ count: count() })
          .from(messages)
          .innerJoin(folderState, eq(messages.id, folderState.messageId))
          .where(and(...newForYouFilters(ctx.db, accountId)))
      )[0]?.count,
      feed: await syncService.getChanges(ctx),
    });

    const beforePlacement: Array<Awaited<ReturnType<typeof capture>>> = [];
    const observedRepo = new Proxy(repo, {
      get(target, prop, receiver) {
        if (prop !== "transaction") return Reflect.get(target, prop, receiver);
        return <Result>(fn: (tx: DrizzleRepo) => Promise<Result>) =>
          target.transaction((tx) =>
            fn(
              new Proxy(tx, {
                get(inner, key, txReceiver) {
                  if (key !== "upsertFolderState") return Reflect.get(inner, key, txReceiver);
                  return async (...args: Parameters<DrizzleRepo["upsertFolderState"]>) => {
                    if (args[1].desiredFolder === "ohmail/Screener") beforePlacement.push(await capture());
                    return inner.upsertFolderState(...args);
                  };
                },
              }),
            ),
          );
      },
    });

    const fleet = new FakeAdapterFleet();
    const adapter = fleet.factory(
      { host: "fixture", port: 143, secure: false, auth: { user: "fixture", pass: "fixture" } },
      { accountId, mailboxId, onConnectionError() {} },
    );
    fleet.behave(mailboxId, {
      deliver: [
        { from: knownSender, subject: knownSubject, messageId: "known@mail.test", internalDate: now },
        { from: "new@unknown.test", subject: unknownSubject, messageId: "new@mail.test", internalDate: now },
      ],
    });
    const beforeMove: Array<Awaited<ReturnType<typeof capture>>> = [];
    const move = adapter.move.bind(adapter);
    adapter.move = async (...args) => {
      beforeMove.push(await capture());
      return move(...args);
    };

    await runSyncCycle({
      repo: observedRepo,
      adapter,
      accountId,
      mailboxId,
      role: "organizer",
      writeAuthority: FIXTURE_LEASE,
      storageCap: UNMETERED_STORAGE_CAP,
      trustedAuthservIds: new Set(),
    });

    expect(beforePlacement).toHaveLength(1);
    expect(beforeMove).toHaveLength(1);
    const [planning] = beforePlacement;
    expect(planning.ohbox).toEqual([knownSubject]);
    expect(planning.count).toBe(1);
    expect(planning.feed.changes.creates.filter((c) => c.type === "message")).toMatchObject([
      { entity: { subject: knownSubject, folder: "INBOX" } },
    ]);
    await mirror.applyResponse(planning.feed);
    const presented = () => presentationReader(mirror, consentPartition(mirror, { now }));
    const before = noticeSampleOf(presented(), null, null, now.getTime());
    expect(before.ohboxUnread).toBe(1);

    const [published] = beforeMove;
    expect(published.ohbox).toEqual([knownSubject]);
    expect(published.count).toBe(1);
    const arrivals = flattenResponse(published.feed)
      .filter((c) => c.type === "message")
      .map((c) => ({ id: c.id, op: c.op, message: c.entity as MessageDTO | undefined }));
    const held = arrivals.find((c) => c.op === "create" && c.message?.subject === unknownSubject);
    expect(held?.message).toMatchObject({ folder: "ohmail/Screener" });
    for (const c of arrivals.filter((c) => c.id === held?.id)) {
      expect(c.message?.folder).toBe("ohmail/Screener");
    }
    expect(fleet.moves.map((m) => m.toFolder)).toEqual(["ohmail/Screener"]);
    await mirror.applyResponse(published.feed);
    const after = presented();
    expect(ohboxView(after).newForYou.map((m) => m.subject)).toEqual([knownSubject]);
    expect(noticeSampleOf(after, null, null, now.getTime()).unreadIds).toEqual(before.unreadIds);
    expect(noticeSampleOf(after, null, null, now.getTime()).screenerWaiting).toBe(1);
  });
});
