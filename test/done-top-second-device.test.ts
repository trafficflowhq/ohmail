import { describe, expect, it } from "vitest";
import { MemoryMirrorStore, ohboxView, type SyncChange } from "@ohmail/client-engine";
import { MessageService, SyncService, TriageService, type ServiceContext } from "@trafficflow/services";
import { makeCtx, seedMessage } from "../packages/services/test/helpers.js";

/**
 * DONE ON A RESURFACED LETTER, SEEN FROM A SECOND DEVICE (2026-12-07). The press on one device puts
 * the letter at the top of Earlier; another device learns it only through `/sync`, so the place
 * must be shared state the delta carries (`openReadAt`), never a guess of the device that pressed.
 * The server's own half: `packages/services/test/done-places-resurfaced-on-top.test.ts`.
 */

const NOW = new Date(Date.UTC(2026, 11, 7, 10, 0, 0));

type World = Awaited<ReturnType<typeof makeCtx>>;

/** Two read letters in the Ohbox: `older` arrived on 3 Dec, `newer` on 6 Dec. */
async function twoReadLetters(w: World): Promise<{ older: string; newer: string }> {
  const older = await seedMessage(w.db, w.accountId, w.mailboxId, {
    folder: "INBOX", unread: false, subject: "older", date: new Date(Date.UTC(2026, 11, 3, 17, 13, 0)),
  });
  const newer = await seedMessage(w.db, w.accountId, w.mailboxId, {
    folder: "INBOX", unread: false, subject: "newer", date: new Date(Date.UTC(2026, 11, 6, 8, 50, 0)),
  });
  return { older, newer };
}

/** A device's mirror, bootstrapped from the snapshot as a cold client is. */
async function deviceFrom(ctx: ServiceContext): Promise<{ store: MemoryMirrorStore }> {
  const snap = await new SyncService().getSnapshot(ctx, { limit: 1000 });
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges(snap.changes as SyncChange[]);
  return { store };
}

describe("a second device draws the same order after it syncs", () => {
  it("before Done the letter is under Resurfaced; after the delta it is first under Earlier", async () => {
    const w = await makeCtx(NOW);
    const { older, newer } = await twoReadLetters(w);
    await new TriageService().setState(w.ctx, older, { state: "resurfaced" });

    const device = await deviceFrom(w.ctx);
    const before = ohboxView(device.store);
    expect(before.resurfaced.map((m) => m.id), "the premise: the other device sees it resurfaced").toEqual([older]);
    expect(before.previouslySeen.map((m) => m.id)).toEqual([newer]);

    // The device's cursor, as it stands once it has drained everything before the press.
    const { cursor } = await new SyncService().getChanges(w.ctx, { since: "0", limit: 1000 });

    // Done on the first device.
    await new MessageService().markSeen(w.ctx, { ids: [older], unread: false });

    const page = await new SyncService().getChanges(w.ctx, { since: cursor, limit: 1000 });
    await device.store.applyChanges([
      ...page.changes.creates, ...page.changes.updates, ...page.changes.moves, ...page.changes.deletes,
    ] as SyncChange[]);
    const after = ohboxView(device.store);
    expect(after.resurfaced).toEqual([]);
    expect(after.previouslySeen.map((m) => m.id), "the second device files it at the top of Earlier").toEqual([older, newer]);

    // And a cold device agrees with the one that took the delta.
    const cold = await deviceFrom(w.ctx);
    expect(ohboxView(cold.store).previouslySeen.map((m) => m.id)).toEqual([older, newer]);

    // A second Done in the same millisecond, on a letter older than both: it stands above the first.
    const oldest = await seedMessage(w.db, w.accountId, w.mailboxId, {
      folder: "INBOX", unread: false, subject: "oldest", date: new Date(Date.UTC(2026, 11, 2, 9, 0, 0)),
    });
    await new TriageService().setState(w.ctx, oldest, { state: "resurfaced" });
    const { cursor: again } = await new SyncService().getChanges(w.ctx, { since: "0", limit: 1000 });
    await new MessageService().patch(w.ctx, oldest, { unread: false });
    const next = await new SyncService().getChanges(w.ctx, { since: again, limit: 1000 });
    await device.store.applyChanges([
      ...next.changes.creates, ...next.changes.updates, ...next.changes.moves, ...next.changes.deletes,
    ] as SyncChange[]);
    expect(ohboxView(device.store).previouslySeen.map((m) => m.id), "the later Done is not first").toEqual([oldest, older, newer]);
    expect(ohboxView((await deviceFrom(w.ctx)).store).previouslySeen.map((m) => m.id)).toEqual([oldest, older, newer]);
  });
});
