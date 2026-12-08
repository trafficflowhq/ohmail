import { bodyOf, MemoryMirrorStore } from "@ohmail/client-engine";
import type { EngineMessage, MessageDTO } from "@ohmail/wire";
import { messageBodies } from "@trafficflow/db";
import { expect, it } from "vitest";
import { makePrivacyService, syncService } from "@trafficflow/services";
import { makeCtx, seedMessage } from "../packages/services/test/helpers.js";

it("shares the allowed letter with a second mirror that already has cached bodies", async () => {
  const { db, ctx, accountId, mailboxId } = await makeCtx();
  const allowed = await seedMessage(db, accountId, mailboxId, { folder: "INBOX" });
  const sibling = await seedMessage(db, accountId, mailboxId, { folder: "INBOX" });
  for (const messageId of [allowed, sibling]) {
    await db.insert(messageBodies).values({ accountId, messageId, text: "Survey notes" });
  }
  async function mirrorWithCachedBodies() {
    const mirror = new MemoryMirrorStore();
    const snapshot = (await syncService.getSnapshot(ctx, {})).changes;
    await mirror.applyChanges(snapshot);
    for (const messageId of [allowed, sibling]) {
      await mirror.putLocal("message_body", messageId, {
        messageId,
        state: "ready",
        text: "Survey notes",
        html: "<p>Survey notes</p>",
        loadedRemoteContent: false,
      });
    }
    return mirror;
  }
  const readGrants = (mirror: MemoryMirrorStore) =>
    [allowed, sibling].map((id) => bodyOf(mirror, mirror.get<EngineMessage>("message", id)!).loadedRemoteContent);
  const second = await mirrorWithCachedBodies();
  expect(readGrants(second)).toEqual([false, false]);

  const privacy = makePrivacyService({
    resolver: { resolve: async () => [] },
    remote: { fetch: async () => { throw new Error("Unexpected image request"); } },
  });
  await privacy.loadRemote(ctx, allowed);
  await privacy.loadRemote(ctx, allowed);
  const delta = await syncService.getChanges(ctx, { since: "0" });
  const messageChanges = delta.changes.updates.filter((change) => change.type === "message");
  expect(messageChanges.map((change) => [change.id, (change.entity as MessageDTO).remoteContent]))
    .toEqual([[allowed, "loaded"]]);
  await second.applyChanges(messageChanges);
  expect(readGrants(second)).toEqual([true, false]);
  expect(readGrants(await mirrorWithCachedBodies())).toEqual([true, false]);
});

it("reconciles an already granted letter in a mirror carried through the upgrade", async () => {
  const { db, ctx, accountId, mailboxId } = await makeCtx();
  const id = await seedMessage(db, accountId, mailboxId, { folder: "INBOX" });
  // The older service stored consent in the body without publishing a message change.
  await db.insert(messageBodies).values({
    accountId, messageId: id, text: "Survey notes", loadedRemoteContent: true,
  });
  const snapshot = (await syncService.getSnapshot(ctx, {})).changes;
  const mirror = new MemoryMirrorStore();
  await mirror.applyChanges(snapshot.map((change) =>
    change.type === "message" && change.id === id
      ? { ...change, entity: { ...(change.entity as MessageDTO), remoteContent: "none" } }
      : change,
  ));
  const cachedBody = {
    messageId: id, state: "ready", text: "Survey notes", html: "<p>Survey notes</p>",
    loadedRemoteContent: false,
  };
  await mirror.putLocal("message_body", id, cachedBody);
  const isAllowed = (store: MemoryMirrorStore) =>
    bodyOf(store, store.get<EngineMessage>("message", id)!).loadedRemoteContent;
  expect(isAllowed(mirror)).toBe(false);
  const before = await syncService.getChanges(ctx, { since: "0" });
  const fresh = new MemoryMirrorStore();
  await fresh.applyChanges(snapshot);
  await fresh.putLocal("message_body", id, cachedBody);
  expect(isAllowed(fresh)).toBe(true);
  const service = makePrivacyService({
    resolver: { resolve: async () => [] },
    remote: { fetch: async () => { throw new Error("Unexpected image request"); } },
  });
  await service.loadRemote(ctx, id);
  const delta = await syncService.getChanges(ctx, { since: before.cursor });
  await mirror.applyChanges(delta.changes.updates);
  expect(isAllowed(mirror)).toBe(true);
});
