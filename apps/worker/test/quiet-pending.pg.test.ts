import {stampMailboxSyncNow} from "../src/mailboxes.js";
import {lightStart} from "../src/start/quiet-turn.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { accounts, folderState, flagState, mailboxes, messages, mailboxFolders, folderOps, junkRescues, organizerRequests, messageFailures, passProgress } from "@trafficflow/db";
import { makeOwnedDb, readLock, type OwnedDb } from "@trafficflow/db/cloud";
import { MIGRATOR_ROLE, ownServersAvailable, startLockGround, type LockGround } from "@trafficflow/db/testing";
import {bindWorker} from "../src/start/bind.js";
import {startSyncKickBell} from "../src/sync-kick.js";
import {pendingSlots,readPending,readVisit} from "../src/start/visit-reads.js";

describe.skipIf(!ownServersAvailable("apps/worker/test/quiet-pending.pg.test.ts"))("quiet checks with row security forced",()=>{
  const database="pending";
  const accountId=randomUUID(), mailboxId=randomUUID(), messageId=randomUUID(), folderId=randomUUID();
  const subject={accountId,mailboxId};
  const location={...subject,folder:"INBOX",uid:1,uidvalidity:1n};
  const mark={accountId,subjectId:mailboxId};
  let ground:LockGround, worker:OwnedDb, fixture:OwnedDb;
  beforeAll(async()=>{
    ground=await startLockGround(17,"quiet",database);
    await ground.setup(database);
    await ground.makeRoles(database);
    await ground.setup(database,MIGRATOR_ROLE,{lock:"apply"});
    const login=ground.connectAs(database,"ohmail_worker");
    try{ expect((await readLock(login,{role:"ohmail_worker"})).verdict).toBe("locked") }finally{await login.end()}
    worker=makeOwnedDb(ground.urlAs(database,"ohmail_worker"),{role:"worker"});
    fixture=makeOwnedDb(ground.urlAs(database,MIGRATOR_ROLE));
    const db=fixture.db;
    await db.insert(accounts).values({id:accountId,name:"fixture"});
    await db.insert(mailboxes).values({accountId,id:mailboxId,provider:"imap",address:[randomUUID(),"example.invalid"].join("@"),initialImportCompletedAt:new Date()});
    await db.insert(messages).values({...subject,id:messageId,dedupKey:randomUUID(),bodyHash:randomUUID()});
    await db.insert(mailboxFolders).values({...subject,id:folderId,folder:"Archive"});
    await db.insert(passProgress).values({...mark,job:"sensitive_fp_backfill",doneAt:new Date()});
  });
  afterAll(async()=>{await worker?.close();await fixture?.close();ground?.stop()});
  const cases = [
    ["folder",folderState,()=>fixture.db.insert(folderState).values({accountId,messageId,desiredFolder:"Archive",observedFolder:"INBOX",lastSetBy:"us"})],
    ["flag",flagState,()=>fixture.db.insert(flagState).values({accountId,messageId,desiredSeen:true,observedSeen:false,lastSetBy:"us"})],
    ["operations",folderOps,()=>fixture.db.insert(folderOps).values({...subject,folderId,op:"create"})],
    ["rescue",junkRescues,()=>fixture.db.insert(junkRescues).values(location)],
    ["failure",messageFailures,()=>fixture.db.insert(messageFailures).values({...location,code:"mime_too_large"})],
    ...["pending","sent"].map(state=>[state,organizerRequests,()=>fixture.db.insert(organizerRequests).values({...subject,state,kind:"message.move",payload:{},decidedAt:new Date()})] as const)
  ] as const;
  it.each(cases)("sees %s only with the worker account binding",async(_,table,seed)=>{
    const {roster,forAccount}=bindWorker(worker.db);
    const db=forAccount(accountId).db;
    const ask=async(handle:typeof db)=>(await readPending(handle,accountId,[mailboxId]))?.mailboxes.get(mailboxId);
    expect(await ask(db)).toBe(false);
    try {
      await seed();
      expect(await ask(roster as unknown as typeof db)).toBe(false);
      expect(await ask(db)).toBe(true);
      const row=await readVisit(db,accountId,mailboxId,true);
      expect(row && (row.pending || row.failed || row.requests || row.operations || row.rescues)).toBe(true);
    }finally{await fixture.db.delete(table).where(eq(table.accountId,accountId))}
  });
  it("a pull pressed after the pending read survives the light freshness stamp",async()=>{
    const db=bindWorker(worker.db).forAccount(accountId).db;
    const pending=await readPending(db,accountId,[mailboxId]);
    expect(pending?.mailboxes.get(mailboxId)).toBe(false);
    await new Promise(resolve=>setTimeout(resolve,100));
    await fixture.db.update(mailboxes).set({syncRequestedAt:sql`now()`}).where(eq(mailboxes.id,mailboxId));
    try{
      const sent=Date.now();
      await stampMailboxSyncNow(db,[mailboxId],Date.now()-lightStart(pending!,{at:sent}));
      const [row]=await db.select({settled:sql<boolean>`${mailboxes.lastSyncAt} >= ${mailboxes.syncRequestedAt}`,
        asked:mailboxes.syncRequestedAt}).from(mailboxes).where(eq(mailboxes.id,mailboxId));
      expect(row?.asked).not.toBeNull();
      expect(row?.settled).toBe(false);
    }finally{
      await fixture.db.update(mailboxes).set({syncRequestedAt:null}).where(eq(mailboxes.id,mailboxId));
    }
  });
  it("keeps a pulse slot with sixteen account reads and the calendar bell in the five-connection pool",async()=>{
    const binding=bindWorker(worker.db);
    const people=Array.from({length:16},()=>({accountId:randomUUID(),id:randomUUID()}));
    await fixture.db.insert(accounts).values(people.map(p=>({id:p.accountId,name:"fixture"})));
    await fixture.db.insert(mailboxes).values(people.map(p=>({...p,provider:"imap",address:[p.id,"example.invalid"].join("@")})));
    const measure=async(limited:boolean)=>{
      const slot=pendingSlots();
      const pressure=people.map(p=>{
        const db=binding.forAccount(p.accountId).db;
        const read=async()=>{
          // Hold a transaction for less than the allowed one second to simulate a busy server.
          await db.transaction(async tx=>{await tx.execute(sql`select pg_sleep(0.45)`)});
          return readPending(db,p.accountId,[p.id]);
        };
        return limited ? slot(read) : read();
      });
      let scans=0;
      const pulse=()=>binding.roster.transaction(async tx=>{await tx.execute(sql`select 1`)});
      const bell=startSyncKickBell({floorMs:50,gapMs:10,isStopped:()=>false,label:"calendar_scan",
        pass:async()=>{await pulse(); scans++}});
      try{
        await new Promise(resolve=>setTimeout(resolve,80));
        const start=Date.now();
        await pulse();
        const elapsed=Date.now()-start;
        await Promise.all(pressure);
        expect(scans).toBeGreaterThan(0);
        return elapsed;
      }finally{bell.stop()}
    };
    expect(await measure(false)).toBeGreaterThan(1000);
    expect(await measure(true)).toBeLessThan(1000);
  },30000);
  it("checks both sweep marks, import, repair, a standing pull and the import ask",async()=>{
    const db=bindWorker(worker.db).forAccount(accountId).db;
    const ask=async()=>(await readPending(db,accountId,[mailboxId]))?.mailboxes.get(mailboxId);
    for(const [column,value] of Object.entries({junkSweepRequestedAt:new Date(),syncRequestedAt:new Date(),initialImportCompletedAt:null,profileImportAskFingerprint:"waiting"})){
      expect(await ask()).toBe(false);
      await fixture.db.update(mailboxes).set({[column]:value}).where(eq(mailboxes.id,mailboxId));
      expect(await ask()).toBe(true);
      await fixture.db.update(mailboxes).set({[column]:value===null?new Date():null}).where(eq(mailboxes.id,mailboxId));
    }
    await fixture.db.insert(passProgress).values({...mark,job:"junk_sweep",requestedAt:new Date()});
    expect(await ask()).toBe(true);
    await fixture.db.delete(passProgress).where(eq(passProgress.accountId,accountId));
    expect(await ask()).toBe(true);
  });
});
