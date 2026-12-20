import {randomUUID} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import postgres from "postgres";
import {drizzle} from "drizzle-orm/postgres-js";
import {brandDialect} from "../src/dialect/index.js";
import {makeChangeWakeHub} from "../src/change-wake.js";
import {recordChange,signalMailWorker} from "../src/change-log.js";
import {PG_TEST_URL,realPgAvailable} from "../src/testing.js";
import {runMigrations} from "../src/migrate.js";

describe.skipIf(!await realPgAvailable())("mail-only wakes",()=>{
  it.each([false,true])("wakes the worker at commit with attach %s while a client holds its cursor",async attach=>{
    vi.stubEnv("TF_SYNC_KICK_QUIET_FLOOR_MS", "10000");
    await runMigrations(PG_TEST_URL);
    const account=randomUUID();
    const sql=postgres(PG_TEST_URL,{max:1});
    const db=brandDialect(drizzle(sql),"pg");
    const mail=vi.fn(),held=vi.fn(),legacy=vi.fn();
    const hub=makeChangeWakeHub(PG_TEST_URL,undefined,{onMailWake:mail});
    const old=makeChangeWakeHub(PG_TEST_URL);
    try{
      hub.subscribe(account,held);
      old.subscribeAll(legacy);
      expect(await hub.ready!()).toBe(true);
      expect(await old.ready!()).toBe(true);
      const publish=()=>db.transaction(tx=>recordChange(tx,{accountId:account,entityType:"message",entityId:randomUUID(),op:"create"}));
      const first=await publish();
      await vi.waitFor(()=>expect(held).toHaveBeenCalledWith(first));
      await vi.waitFor(()=>expect(legacy).toHaveBeenCalledTimes(1));
      await db.transaction(async tx=>{
        await signalMailWorker(tx,account,attach);
        expect(mail).not.toHaveBeenCalled();
      });
      await vi.waitFor(()=>expect(mail).toHaveBeenCalledWith(account,attach));
      expect(held).toHaveBeenCalledTimes(1);
      expect(legacy).toHaveBeenCalledTimes(1);
      expect(await publish()).toBe(first+1n);
      await vi.waitFor(()=>expect(held).toHaveBeenCalledTimes(2));
    }finally{vi.unstubAllEnvs();await hub.end();await old.end();await sql.end()}
  },90000);
});

import { and, eq, isNull, lt, ne, or } from "drizzle-orm";
import { accounts, mailboxes } from "../src/schema-mail.js";
import { ringFilingDoorbell, FILING_DOORBELL_MIN_GAP_MS } from "../src/filing-doorbell.js";

it.skipIf(!await realPgAvailable())("keeps the original filing statement and only the ordinary change wake by default", async () => {
  await runMigrations(PG_TEST_URL);
  const account = randomUUID(), box = randomUUID();
  const sql = postgres(PG_TEST_URL, { max: 1 });
  const queries: string[] = [];
  const db = brandDialect(drizzle(sql, { logger: { logQuery(query) { queries.push(query) } } }), "pg");
  const mail = vi.fn(), seen = vi.fn();
  const hub = makeChangeWakeHub(PG_TEST_URL, undefined, { onMailWake: mail });
  try {
    await db.insert(accounts).values({id: account, name: "Filing"});
    await db.insert(mailboxes).values({id: box, accountId: account, provider: "imap", address: randomUUID()});
    hub.subscribe(account, seen);
    expect(await hub.ready!()).toBe(true);
    const now = new Date();
    const base = db.update(mailboxes).set({syncRequestedAt: now}).where(and(
      eq(mailboxes.id, box), ne(mailboxes.status, "disabled"),
      or(isNull(mailboxes.syncRequestedAt), lt(mailboxes.syncRequestedAt, new Date(now.getTime() - FILING_DOORBELL_MIN_GAP_MS))),
    )).returning({id: mailboxes.id}).toSQL();
    vi.stubEnv("TF_SYNC_KICK_QUIET_FLOOR_MS", undefined);
    queries.length = 0;
    await db.transaction(async tx => {
      expect(await ringFilingDoorbell(tx, box, now)).toBe(true);
      await signalMailWorker(tx, account);
      await signalMailWorker(tx, account, true);
    });
    expect.soft(queries).toEqual([base.sql]);
    const seq = await db.transaction(tx => recordChange(tx, {accountId: account, entityType: "message", entityId: randomUUID(), op: "create"}));
    await vi.waitFor(() => expect(seen).toHaveBeenCalledWith(seq));
    expect(mail).not.toHaveBeenCalled();
    vi.stubEnv("TF_SYNC_KICK_QUIET_FLOOR_MS", "10000");
    await db.transaction(tx => ringFilingDoorbell(tx, box, new Date(now.getTime() + FILING_DOORBELL_MIN_GAP_MS + 1)));
    await vi.waitFor(() => expect(mail).toHaveBeenCalledWith(account, false));
    expect(seen).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllEnvs();
    await hub.end();
    await db.delete(accounts).where(eq(accounts.id, account));
    await sql.end();
  }
}, 90000);
