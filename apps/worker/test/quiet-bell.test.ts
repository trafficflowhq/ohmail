import {afterEach,expect,it,vi} from "vitest";
import {startSyncKickBell} from "../src/sync-kick.js";
import {quietConfigFrom} from "../src/config.js";
/** The bell counts its gaps by performance.now, which the default leaves running. */
const stopClocks=()=>vi.useFakeTimers({toFake:["setTimeout","clearTimeout","setInterval","clearInterval","setImmediate","clearImmediate","Date","performance"]});
afterEach(()=>{vi.useRealTimers()});
function bell(mail:boolean){
 let generation=0;
 const times:number[]=[];
 const start=Date.now();
 let lost=false;
 const source={subscribeAll:()=>()=>{},checkpoint(){const at=generation; return ()=>at===generation}};
 const control=startSyncKickBell({source,floorMs:3000,gapMs:1000,isStopped:()=>false,
   ...(mail?{quietFloorMs:10000}:{label:"calendar_scan"}),
   pass:async(by)=>{times.push(Date.now()-start);return by==="floor" && lost}
 });
 return {times,control,gap(){generation++},lose(){lost=true}};
}
it("extends only the mail floor and goes back immediately on a listener gap",async()=>{
 stopClocks();
 const mail=bell(true);
 await vi.advanceTimersByTimeAsync(13000);
 expect(mail.times).toEqual([3000,13000]);
 mail.gap();
 await vi.advanceTimersByTimeAsync(3000);
 expect(mail.times.at(-1)).toBe(16000);
 mail.control.ring("account");
 await vi.advanceTimersByTimeAsync(10);
 expect(mail.times).toHaveLength(4);
 mail.control.stop();
});
it("falls back for ten minutes on an unannounced stamp",async()=>{
 stopClocks();
 const mail=bell(true);
 await vi.advanceTimersByTimeAsync(3001);
 mail.lose();
 await vi.advanceTimersByTimeAsync(15999);
 expect(mail.times).toEqual([3000,13000,16000,19000]);
 mail.control.stop();
});
it("keeps calendar scan times identical with the mail floor set",async()=>{
 stopClocks();
 const script=async(value?:string)=>{
  const {quietFloorMs}=quietConfigFrom({TF_SYNC_KICK_QUIET_FLOOR_MS:value});
  const calendar=bell(false);
  const mail=bell(quietFloorMs>3000);
  calendar.control.ring("a");
  await vi.advanceTimersByTimeAsync(100);
  calendar.control.ring("a");
  await vi.advanceTimersByTimeAsync(18000);
  calendar.control.stop();mail.control.stop();
  return calendar.times;
 };
 expect(await script("10000")).toEqual(await script());
 for(const v of ["2999","12001"]) expect(()=>quietConfigFrom({TF_SYNC_KICK_QUIET_FLOOR_MS:v})).toThrow("TF_SYNC_KICK_QUIET_FLOOR_MS");
});

import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
const root=fileURLToPath(new URL("../../../",import.meta.url));
it("pairs every stamp writer with a worker signal or an existing change in its transaction",()=>{
 const files=execFileSync("git",["ls-files","packages/*/src/*.ts","apps/*/src/*.ts"],{cwd:root,encoding:"utf8"}).trim().split("\n");
 const census:Record<string,number>={};
 for(const file of files){
   if(file.includes(".test.") || file.includes("/schema-"))continue;
   const src=readFileSync(root+file,"utf8").replace(/\/\/.*|\/\*[\s\S]*?\*\//g,"");
   const writes=src.match(/\bsyncRequestedAt:\s*(?!\s|null\b|Date\b|true\b|SQL\b)|\bsync_requested_at\s*=\s*(?!\s|null\b)/gi);
   if(!writes)continue;
   census[file]=writes.length;
 }
 expect(census).toEqual({
   "packages/api/src/account-reopen.ts":1,"packages/api/src/junk-window.ts":2,
   "packages/db/src/filing-doorbell.ts":1,"packages/db/src/organizer-park.ts":1,
   "packages/services/src/folder-ops-service.ts":1,"packages/services/src/mailbox-service.ts":2,
   "packages/services/src/send-service.ts":2,
 });
 const source=(name:string)=>readFileSync(root+"packages/"+name+".ts","utf8");
 for(const [name,n] of [["api/src/account-reopen",1],["api/src/junk-window",2],["services/src/mailbox-service",7],["db/src/filing-doorbell",1]] as const)
   expect(source(name).match(/await signalMailWorker\(/g)?.length,name).toBe(n);
 expect(source("services/src/mailbox-service").match(/newMailboxDoorbell\(ctx.db\)/g)).toHaveLength(6);
 expect(source("services/src/send-service")).toContain("await publishSentReaderChanges(");
 expect(source("services/src/folder-ops-service")).toContain("await recordChange(");
});
