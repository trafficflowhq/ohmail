import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { bindDb, folderState, mailboxes, messages, rules, type Tx } from "@trafficflow/db";
import { runMigrations } from "@trafficflow/db/admin";
import { dialect } from "@trafficflow/db/dialect";
import { realPgAvailable } from "@trafficflow/db/testing";
import { ImapAdapter } from "@trafficflow/core/adapters/imap";
import { UNMETERED_STORAGE_CAP } from "@trafficflow/core/mail";
import { gapCatchupPass, gapOpenStart } from "@ohmail/organizer/gap-catchup";
import { ruleRetroPass } from "@ohmail/organizer/rule-retro";
import { runSyncCycle, type SyncDeps } from "@ohmail/organizer/sync";
import { rulesService, type ServiceContext } from "@trafficflow/services/mail";
import { FIXTURE_LEASE } from "../../../packages/organizer/test/_door.js";
import {
  DB_URL, emlOf, imapCfg, makeHarness, rawClient, uidInFolder,
} from "../../../packages/organizer/test/_workerenv.js";
import { clearOrganizerStandDown, refreshOrganizerHolder } from "../src/mailboxes.js";
import { rigAppendDate, rigAppendDates } from "../../../test/support/rig-append-date.js";

const AVAILABLE = await realPgAvailable(DB_URL);
const SENDER = "alerts@service.example";
const NEWS = "ohmail/News";
const TRUST = async () => new Set<string>();
type World = Awaited<ReturnType<typeof makeHarness>>;

async function addReader(world: World, createdAt: Date) {
  const cfg = imapCfg();
  const [box] = await world.db.insert(mailboxes).values({
    accountId: world.accountId, provider: "imap", address: cfg.auth.user, organizerRole: "reader", createdAt,
  }).returning({ id: mailboxes.id });
  const adapter = new ImapAdapter(cfg);
  await adapter.connect();
  return { ...world, cfg, adapter, mailboxId: box!.id };
}

function sync(box: World, role: SyncDeps["role"]) {
  return runSyncCycle({
    accountId: box.accountId, mailboxId: box.mailboxId, adapter: box.adapter, repo: box.repo, role,
    storageCap: UNMETERED_STORAGE_CAP, writeAuthority: FIXTURE_LEASE, trustedAuthservIds: new Set(),
  });
}

function rulePress(world: World, applyRetro: boolean, at: Date) {
  const ctx = { accountId: world.accountId, db: bindDb(world.db, { account: world.accountId }), now: () => at };
  return rulesService.create(ctx as ServiceContext, {
    kind: "sender", match: SENDER, destination: NEWS, applyRetro,
  });
}

async function locations(box: World) {
  const rows = await box.db.select({ observed: folderState.observedFolder, desired: folderState.desiredFolder })
    .from(messages)
    .innerJoin(folderState, eq(folderState.messageId, messages.id))
    .where(and(eq(messages.mailboxId, box.mailboxId), eq(messages.fromAddress, SENDER)));
  return rows.map(({ observed, desired }) => [observed, desired]);
}

async function append(client: Awaited<ReturnType<typeof rawClient>>, at?: Date) {
  const messageId = `${randomUUID()}@service.example`;
  const raw = emlOf({ from: SENDER, subject: "Security alert", messageId });
  if (at === undefined) await client.append("INBOX", raw);
  else await client.append("INBOX", raw, [], at);
  return messageId;
}

describe.skipIf(!AVAILABLE)("account sender rules during organizer handover", () => {
  beforeAll(async () => { await runMigrations(DB_URL); }, 90_000);

  it("files an already mirrored arrival by the account rule when its new mailbox begins organizing", async () => {
    const first = await makeHarness();
    const [earlierAt, nextAt] = rigAppendDates([30_000, 20_000]);
    const gapStart = new Date(earlierAt!.getTime() - 30_000);
    await clearOrganizerStandDown(first.db, first.mailboxId);
    await rulePress(first, false, new Date(gapStart.getTime() - 60_000));
    const second = await addReader(first, gapStart);
    const client = await rawClient(second.cfg);
    try {
      const earlier = await append(client, earlierAt!);
      const next = await append(client, nextAt!);
      await refreshOrganizerHolder(second.db, second.mailboxId, {}, {
        gap: "open",
        opensAt: gapOpenStart(dialect(second.db as unknown as Tx), {
          occupancy: "none", stoppedAt: null, travelled: null, written: null, self: "fixture",
        }),
      });
      await sync(second, "reader");
      expect(await locations(second)).toEqual([["INBOX", "INBOX"], ["INBOX", "INBOX"]]);

      await clearOrganizerStandDown(second.db, second.mailboxId);
      const later = await append(client);
      await sync(second, "organizer");
      const page = () => gapCatchupPass(second.db as unknown as Tx, {
        accountId: second.accountId, clearanceFor: () => ({ kind: "clear" }),
        trustedAuthservIdsFor: TRUST, batch: 1, maxPages: 1,
      });
      expect(await page()).toEqual({ moved: 1, offered: 0, completed: 0, pending: [second.mailboxId] });
      expect(await page()).toEqual({ moved: 1, offered: 0, completed: 0, pending: [second.mailboxId] });
      expect(await page()).toEqual({ moved: 0, offered: 0, completed: 1 });
      await sync(second, "organizer");

      expect((await uidInFolder(client, "ohmail.News", later)).length).toBe(1);
      expect((await uidInFolder(client, "ohmail.News", earlier)).length).toBe(1);
      expect((await uidInFolder(client, "ohmail.News", next)).length).toBe(1);
      expect(await locations(second)).toEqual([[NEWS, NEWS], [NEWS, NEWS], [NEWS, NEWS]]);
    } finally {
      await client.logout();
      await second.adapter.close();
      await first.adapter.close();
    }
  });

  it.each(["older manual rule", "priority edit", "future-only retarget"] as const)(
    "keeps the route in force at delivery after a previous holder leaves (%s)",
    async (scenario) => {
      const first = await makeHarness();
      const arrivedAt = rigAppendDate(20_000);
      const holderEndedAt = new Date(arrivedAt.getTime() - 30_000);
      const ruleAt = new Date(holderEndedAt.getTime() - 30_000);
      await clearOrganizerStandDown(first.db, first.mailboxId);
      if (scenario === "older manual rule") {
        await first.db.insert(rules).values({
          accountId: first.accountId, kind: "sender", match: SENDER, destination: NEWS,
          provenance: "manual", updatedAt: ruleAt,
        });
      } else {
        await rulePress(first, false, ruleAt);
      }
      const second = await addReader(first, ruleAt);
      const client = await rawClient(second.cfg);
      try {
        await second.db.update(mailboxes).set({
          gapSince: holderEndedAt, heldElsewhereUntil: holderEndedAt,
        }).where(eq(mailboxes.id, second.mailboxId));
        const message = await append(client, arrivedAt);
        await sync(second, "reader");
        expect(await locations(second)).toEqual([["INBOX", "INBOX"]]);

        if (scenario !== "older manual rule") {
          const [rule] = await first.db.select({ id: rules.id }).from(rules)
            .where(eq(rules.accountId, first.accountId));
          const ctx = {
            accountId: first.accountId, db: bindDb(first.db, { account: first.accountId }), now: () => new Date(),
          };
          await rulesService.update(ctx as ServiceContext, rule!.id,
            scenario === "priority edit" ? { priority: 15 } : { destination: "ohmail/Receipts", applyRetro: false });
        }

        await clearOrganizerStandDown(second.db, second.mailboxId);
        const result = await gapCatchupPass(second.db as unknown as Tx, {
          accountId: second.accountId, clearanceFor: () => ({ kind: "clear" }),
          trustedAuthservIdsFor: TRUST,
        });
        await sync(second, "organizer");
        if (scenario === "future-only retarget") {
          expect(result.moved).toBe(0);
          expect(result.offered).toBe(0);
          expect(await locations(second)).toEqual([["INBOX", "INBOX"]]);
          expect(await uidInFolder(client, "INBOX", message)).toHaveLength(1);
        } else {
          expect(result.moved).toBe(1);
          expect(result.offered).toBe(0);
          expect(await locations(second)).toEqual([[NEWS, NEWS]]);
          expect(await uidInFolder(client, "ohmail.News", message)).toHaveLength(1);
        }
      } finally {
        await client.logout();
        await second.adapter.close();
        await first.adapter.close();
      }
    },
  );

  it("honors a move-existing create over an existing rule across both organized mailboxes", async () => {
    const first = await makeHarness();
    const second = await addReader(first, new Date());
    const one = await rawClient(first.cfg);
    const two = await rawClient(second.cfg);
    try {
      const old = rigAppendDate(60_000);
      const firstMessage = await append(one, old);
      const secondMessage = await append(two, old);
      await sync(first, "reader");
      await sync(second, "reader");
      await clearOrganizerStandDown(first.db, first.mailboxId);
      await clearOrganizerStandDown(second.db, second.mailboxId);
      await rulePress(first, false, new Date());
      expect(await locations(first)).toEqual([["INBOX", "INBOX"]]);
      expect(await locations(second)).toEqual([["INBOX", "INBOX"]]);

      await rulePress(first, true, new Date());
      const moved = await ruleRetroPass(first.db as unknown as Tx, {
        accountId: first.accountId, trustedAuthservIdsFor: TRUST,
      });
      await sync(first, "organizer");
      await sync(second, "organizer");

      expect(moved.moved).toBe(2);
      expect((await uidInFolder(one, "ohmail.News", firstMessage)).length).toBe(1);
      expect((await uidInFolder(two, "ohmail.News", secondMessage)).length).toBe(1);
      expect(await locations(first)).toEqual([[NEWS, NEWS]]);
      expect(await locations(second)).toEqual([[NEWS, NEWS]]);
      const stored = await first.db.select({ id: rules.id }).from(rules)
        .where(and(eq(rules.accountId, first.accountId), eq(rules.match, SENDER)));
      expect(stored.length).toBe(1);
    } finally {
      await one.logout();
      await two.logout();
      await first.adapter.close();
      await second.adapter.close();
    }
  });
});
