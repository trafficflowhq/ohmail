import { expect, it, vi } from "vitest";
import { quietConfigFrom } from "../src/config.js";
import { WORKER_PASSES } from "../src/pass-registry.js";
import { visitProof, verdict, QuietAudit, jitter, freshPending } from "../src/start/quiet-turn.js";
import { sameQuietFolders } from "@trafficflow/core/adapters/imap";
import { startMeter, meter } from "../src/cost-meter.js";

const proof={uidValidity:"99",uidNext:8,messages:6,highestModseq:"9007199254740992"};
const folders=new Map([["INBOX",proof],["Archive",proof]]);
const now=123456;
const evidence={at:now,folders,connection:1,events:0};
const ready={now,settled:true,pending:false,signal:1,lease:"held",fullMs:600000,
  last:{...evidence,signal:1,continuous:()=>true,lease:"held",due:now+100,lights:0}, current:evidence};
it("requires two proofs, a continuous listener and a successful full turn in this lease",()=>{
  expect(verdict(ready)).toBe("light");
  for(const difference of [{settled:false},{pending:true},{signal:2},{lease:"new"},{last:undefined},
    {last:{...ready.last,continuous:()=>false}},{current:{...evidence,events:1}},
    {current:{...evidence,connection:2}},{current:{...evidence,folders:new Map()}}])
    expect(verdict({...ready,...difference})).not.toBe("light");
});
it("forces a full turn even with a stuck clock and only shortens the deadline",()=>{
  expect(verdict({...ready,last:{...ready.last,lights:11}})).toBe("count");
  expect(verdict({...ready,now:now+100})).toBe("floor");
  expect(jitter(1000,()=>0)).toBe(800);
  expect(jitter(1000,()=>1)).toBe(1000);
});
it("requires every scanned folder, exact modseq, counts and epoch",()=>{
  expect(sameQuietFolders(folders,folders)).toBe(true);
  expect(sameQuietFolders(folders,new Map([["INBOX",proof]]))).toBe(false);
  for(const change of [{uidValidity:"100"},{highestModseq:"9007199254740993"},{uidNext:9},{messages:5}]){
    expect(sameQuietFolders(folders,new Map([["INBOX",proof],["Archive",{...proof,...change}]]))).toBe(false);
  }
});
it("fails closed for a missing mailbox, stale, failed or slow account read",()=>{
  const pending={accountId:"a",at:now,mailboxes:new Map([["one",false],["two",false]])};
  expect(freshPending(pending,"a","one",now)).toBe(false);
  expect(freshPending(pending,"a","two",now+5001)).toBe(true);
  expect(freshPending(pending,"b","one",now)).toBe(true);
  expect(freshPending(pending,"a","three",now)).toBe(true);
  expect(freshPending(undefined,"a","one",now)).toBe(true);
  pending.mailboxes.set("two",true);
  expect(freshPending(pending,"a","one",now)).toBe(true);
});
it("observes writes in shadow, trips on a sampled disagreement and forgets trips at restart",async()=>{
  const stop=startMeter(true,0);
  try{
    const warn=vi.fn();
    const audit=new QuietAudit(warn,()=>0);
    const run=async()=>{meter()!.statement("update")};
    await audit.compare("turn","shadow","cycle.visit.full","account",run);
    expect(meter()!.window().would_skip_but_changed["cycle.visit.full"]).toBe(1);
    expect(audit.position("turn","on")).toBe("audit");
    await audit.compare("turn","audit","cycle.visit.full","account",run);
    expect(meter()!.window().light_audit_changed["cycle.visit.full"]).toBe(1);
    expect(audit.position("turn","on")).toBe("shadow");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(new QuietAudit(warn,()=>0.8).position("turn","on")).toBe("skip");
  }finally{stop()}
});
it("classifies every registry visit and rejects unsafe worker settings by name",()=>{
  expect(Object.keys(visitProof).sort()).toEqual(WORKER_PASSES.filter(p=>p.triggers.includes("visit")).map(p=>p.name).sort());
  expect(quietConfigFrom({})).toMatchObject({quietTurn:"off",quietProfiles:[],quietFullMs:600000});
  for(const [key,value] of Object.entries({TF_QUIET_TURN:"yes",TF_QUIET_FULL_MS:"900001",TF_QUIET_TURN_PROFILES:"other"}))
    expect(()=>quietConfigFrom({[key]:value})).toThrow(key);
});

import { EventEmitter } from "node:events";
import { ImapAdapter } from "@trafficflow/core/adapters/imap";
import { readPending } from "../src/start/visit-reads.js";

async function scriptedInbox(){
  const wake=vi.fn();
  const client=Object.assign(new EventEmitter(),{
    serverInfo:{name:"Dovecot"},capabilities:new Set(["IDLE","CONDSTORE","LIST-STATUS"]),
    mailbox:{path:"INBOX",uidValidity:99n,uidNext:8},
    list:async()=>[],idle:async()=>true,getMailboxLock:async()=>({release(){}}),untaggedFetch:vi.fn()
  });
  const adapter=new ImapAdapter({host:"fixture.invalid",port:993,secure:true,auth:{user:"fixture",pass:"fixture"}},{client});
  await adapter.connect();
  const stop=await adapter.watch(wake);
  expect(adapter.quietProfile()).toBe("dovecot");
  const status=new Map([...folders].map(([name,value])=>[name,{...value,uidValidity:99n,highestModseq:BigInt(value.highestModseq)}]));
  Object.assign(adapter,{lastInboxSeen:{uidValidity:"99",uidNext:8},foldersToScan:async()=>({folders:[...folders.keys()],listed:new Set(folders.keys()),status})});
  return {client,adapter,wake,status,stop};
}
it.each(["flags","expunge","exists","fetch"])("refuses stale selected status after untagged %s",async(event)=>{
  const {client,adapter,stop}=await scriptedInbox();
  const last=await adapter.prepareQuietScan();
  if(event==="fetch") client.untaggedFetch({}); else client.emit(event,{path:"INBOX"});
  const current=await adapter.prepareQuietScan();
  expect(verdict({...ready,last:{...ready.last,...last},current})).toBe("provider");
  await stop();
});
it("catches silent UID growth and rejects an incomplete scan",async()=>{
  const {adapter,wake,status,stop}=await scriptedInbox();
  status.get("INBOX")!.uidNext++;
  await adapter.prepareQuietScan();
  expect(wake).toHaveBeenCalledTimes(1);
  status.delete("Archive");
  expect(await adapter.prepareQuietScan()).toBeUndefined();
  await stop();
});
it("does not trust a slow or failed read even if its result would be empty",async()=>{
  const clock=vi.spyOn(Date,"now");
  try{
    for(const fail of [true,false]){
      clock.mockReturnValueOnce(now).mockReturnValue(now+1001);
      const db={select:()=>({from:()=>({where:async()=>{if(fail)throw Error("unavailable");return [{id:"one",repaired:true,noImportAsk:true,imported:true}]}})})};
      expect(await readPending(db as never,"a",["one"])).toBeUndefined();
    }
  }finally{clock.mockRestore()}
});

import {readVisit,visitPredicates} from "../src/start/visit-reads.js";
it("uses one predicate census for both reads and preserves the original projection when off",async()=>{
  const projections:string[][]=[];
  const db={
    select:(fields:object)=>{
      projections.push(Object.keys(fields).sort());
      return {from:()=>({where:async()=>[]})};
    },
    transaction:(run:(tx:unknown)=>unknown)=>run(db),
  };
  await readPending(db as never,"account",["box"]);
  await readVisit(db as never,"account","box",true);
  await readVisit(db as never,"account","box");
  const shared=Object.keys(visitPredicates("account","box")).sort();
  const folders=["junkFolder","trashFolder","sentFolder"];
  expect(shared).toEqual(["failed","imported","noImportAsk","operations","pending","repaired","requests","rescues","sweep","sync"]);
  expect(projections[0]).toEqual(["id",...shared].sort());
  expect(projections[1]).toEqual([...folders,...shared].sort());
  expect(projections[2]).toEqual(projections[1]!.filter(key=>key!=="failed" && key!=="sync"));
});

import * as reads from "../src/start/visit-reads.js";
it("bounds pending reads across rotations and stops waiting for a busy driver after one second",async()=>{
  vi.useFakeTimers();
  try{
    const slot=reads.pendingSlots();
    const finish:Array<()=>void>=[];
    const run=vi.fn(()=>new Promise<undefined>(resolve=>finish.push(()=>resolve(undefined))));
    const jobs=Array.from({length:16},()=>slot(run));
    expect(run).toHaveBeenCalledTimes(2);
    finish[0]!();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(999);
    expect(await Promise.all(jobs)).toEqual(Array(16).fill(undefined));
    const next=slot(run);
    expect(run).toHaveBeenCalledTimes(3);
    finish[1]!();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(4);
    finish.slice(2).forEach(done=>done());
    await next;
  }finally{vi.useRealTimers()}
});

it("declines even matching LIST data on a selected inbox without an untagged event",async()=>{
  const {adapter,stop}=await scriptedInbox();
  const current=await adapter.prepareQuietScan();
  expect(current).toBeDefined();
  expect(verdict({...ready,last:{...ready.last,...current},current})).toBe("selected");
  await stop();
});

import {queueSection} from "../src/start/queue.js";
import type {WorkerScope} from "../src/start/scope.js";

it("keeps a tripped rule in shadow across leaders of the same shard only",async()=>{
  const stop=startMeter(true,0);
  const warn=vi.fn();
  const leader=(shardIndex:number)=>{
    const scope={config:{shardIndex,quietRandom:()=>0},log:{warn}} as unknown as WorkerScope;
    queueSection(scope);
    return scope;
  };
  try {
    const first=leader(2);
    first.quietSignals.add("account");
    await first.quietAudit.compare("turn","audit","cycle.visit.full","account",async()=>meter()!.statement("insert"));
    const replacement=leader(2);
    expect(replacement.quietSignals.size).toBe(0);
    expect(replacement.quietAudit.position("turn","on")).toBe("shadow");
    expect(replacement.quietAudit.position("tail","on")).toBe("audit");
    expect(leader(3).quietAudit.position("turn","on")).toBe("audit");
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {stop()}
});

it("logs only disagreements in shadow and keeps both ordinary passes running", async () => {
  const stop = startMeter(true, 0);
  const warn = vi.fn();
  const scope = { config: {}, log: { warn } } as unknown as WorkerScope;
  queueSection(scope);
  const audit = scope.quietAudit;
  try {
    for (const [rule, pass] of [["turn", "cycle.visit.full"], ["tail", "tail.gate_release"]] as const) {
      expect(audit.position(rule, "shadow")).toBe("shadow");
      const before = warn.mock.calls.length;
      expect(await audit.compare(rule, "shadow", pass, "account", async () => "ordinary")).toBe("ordinary");
      expect(warn).toHaveBeenCalledTimes(before);
      await audit.compare(rule, "shadow", pass, "account", async () => meter()!.statement("update"));
      expect(warn).toHaveBeenCalledTimes(before + 1);
      expect(warn).toHaveBeenLastCalledWith("quiet_shadow_disagreement", { rule, pass });
      expect(audit.tripped.size).toBe(0);
    }
  } finally { stop() }
});

it("observes inbox growth in shadow without issuing an extra wake or consuming it", async () => {
  const {adapter, wake, status, stop} = await scriptedInbox();
  try {
    status.get("INBOX")!.uidNext++;
    await adapter.prepareQuietScan(false);
    expect(wake).not.toHaveBeenCalled();
    await adapter.prepareQuietScan(true);
    expect(wake).toHaveBeenCalledTimes(1);
  } finally { await stop() }
});

it("limits warnings by rule, pass and account for an hour without losing disagreements", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const stop = startMeter(true, 0);
  const warn = vi.fn();
  const scope = { config: { shardIndex: 9 }, log: { warn } } as unknown as WorkerScope;
  queueSection(scope);
  const audit = scope.quietAudit;
  const start = Date.now();
  const hour = 60 * 60 * 1000;
  const work = async () => meter()!.statement("update");
  const passName = "tail.gate_release";
  try {
    await audit.compare("tail", "audit", passName, "first", work);
    expect(audit.tripped.has("tail")).toBe(true);
    expect(warn).toHaveBeenCalledWith("quiet_rule_tripped", { rule: "tail", pass: passName });
    await audit.compare("tail", "shadow", passName, "first", work);
    await audit.compare("tail", "shadow", passName, "second", work);
    await audit.compare("tail", "shadow", "tail.list_address_backfill", "first", work);
    await audit.compare("turn", "shadow", "cycle.visit.full", "first", work);
    vi.setSystemTime(start + hour - 1);
    await audit.compare("tail", "shadow", passName, "first", work);
    await audit.compare("turn", "shadow", "cycle.visit.full", "first", work);
    expect(warn).toHaveBeenCalledTimes(4);
    const counts = meter()!.window();
    expect(counts.tail_audit_worked[passName]).toBe(1);
    expect(counts.tail_would_skip_but_worked[passName]).toBe(3);
    expect(counts.would_skip_but_changed["cycle.visit.full"]).toBe(2);
    vi.setSystemTime(start + hour);
    await audit.compare("tail", "shadow", passName, "first", work);
    expect(warn).toHaveBeenCalledTimes(5);
    expect(warn).toHaveBeenLastCalledWith("quiet_shadow_disagreement", { rule: "tail", pass: passName });
  } finally {
    stop();
    vi.useRealTimers();
  }
});
