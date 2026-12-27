import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { bindDb, type Tx } from "@trafficflow/db";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import {
  lockedQueryGroundAvailable, startLockedQueryGround, type LockedQueryGround,
} from "../../../packages/db/test/_locked-query-ground.js";
import { screenerAutoSuggestPass } from "@ohmail/organizer/screener-auto-suggest";
import { fakeSpendPort } from "../../../packages/organizer/test/_spendport.js";

const available = lockedQueryGroundAvailable("away-reply-locked.pg.test.ts");
const database = "locked_away_replies";

describe.skipIf(!available)("suggestion retries with forced row security", () => {
  let ground: LockedQueryGround;
  let owner: postgres.Sql;
  let worker: postgres.Sql;
  let workerDb: ReturnType<typeof makeOwnedDb>;

  beforeAll(async () => {
    ground = await startLockedQueryGround(import.meta.url, database, "ohmail_worker");
    owner = postgres(ground.ownerUrl, { max: 1, onnotice: () => {} });
    worker = postgres(ground.runtimeUrl, { max: 1, onnotice: () => {} });
    workerDb = makeOwnedDb(ground.runtimeUrl);
    const [policy] = await worker<{ active: boolean }[]>`
      select pg_catalog.row_security_active('public.messages') as active`;
    expect(policy?.active).toBe(true);
  }, 180_000);

  afterAll(async () => {
    await workerDb?.close();
    await worker?.end({ timeout: 2 });
    await owner?.end({ timeout: 2 });
    await ground?.close();
  });

  it("honors a queued suggestion retry from before opt-in under row security", async () => {
    const id = randomUUID();
    const optedInAt = new Date("2025-12-20T00:00:00Z");
    const createdAt = new Date("2025-12-10T00:00:00Z");
    await owner`insert into accounts (id) values (${id})`;
    await owner`insert into account_settings (account_id, auto_suggest_at) values (${id}, ${optedInAt})`;
    const [mailbox] = await owner<{ id: string }[]>`insert into mailboxes
      (account_id, provider, address, organizer_role)
      values (${id}, 'imap', 'retry-mailbox@example.test', 'organizer') returning id`;
    const [message] = await owner<{ id: string }[]>`insert into messages
      (account_id, mailbox_id, body_hash, dedup_key, from_address, date, created_at, unread)
      values (${id}, ${mailbox!.id}, 'fixture', 'retry', 'retry-sender@example.test', ${createdAt}, ${createdAt}, true)
      returning id`;
    await owner`insert into folder_state (account_id, message_id, desired_folder, observed_folder, last_set_by, reconcile_status)
      values (${id}, ${message!.id}, 'ohmail/Screener', 'ohmail/Screener', 'external', 'settled')`;
    await owner`insert into message_instances (account_id, mailbox_id, message_id, folder, uidvalidity, uid, is_primary)
      values (${id}, ${mailbox!.id}, ${message!.id}, 'ohmail/Screener', 1, 1, true)`;
    await owner`insert into routing_decisions (account_id, message_id, destination, input_provenance, status)
      values (${id}, ${message!.id}, 'ohmail/Screener', 'screener_suggestion_retry', 'retry_due')`;
    const credits = fakeSpendPort();
    credits.budget(0);
    const unreachable = async () => { throw new Error("the test spend port cannot buy a suggestion"); };
    const db = bindDb(workerDb.db, { account: id }) as unknown as Tx;
    const result = await screenerAutoSuggestPass(db, {
      accountId: id, classifier: { classify: unreachable, screen: unreachable }, credits,
      now: () => new Date("2026-01-01T00:00:00Z"),
    });
    expect(result).toMatchObject({ examined: 1, stopped: "out_of_credits" });
  });
});
