import {EventEmitter} from "node:events";
import {it,expect,vi,afterEach} from "vitest";
import {ImapAdapter} from "@trafficflow/core/adapters/imap";
import {quietConfigFrom} from "../src/config.js";
afterEach(()=>{vi.useRealTimers()});
async function setup(){
  vi.useFakeTimers();
  let busy=true;
  const client=Object.assign(new EventEmitter(),{
    capabilities:new Set(["IDLE"]),mailbox:{path:"INBOX"},list:async()=>[],idle:vi.fn(async()=>true),
    connectionBusy:()=>busy,getMailboxLock:async()=>({release(){}}),
  });
  const adapter=new ImapAdapter({host:"fixture.invalid",port:993,secure:true,auth:{user:"fixture",pass:"fixture"}},{client,idleRearm:true});
  await adapter.connect();
  const stop=await adapter.watch(()=>{});
  await vi.advanceTimersByTimeAsync(0);
  return {adapter,stop,client,release(){busy=false}};
}
it.each([250,1250,3250])("retries at the next free turn after %i ms",async(at)=>{
  const {client,release,stop}=await setup();
  await vi.advanceTimersByTimeAsync(at-1);
  release();
  expect(client.idle).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(client.idle).toHaveBeenCalledTimes(1);
  await stop();
});
it("cancels the old generation at reconnect and unwatch",async()=>{
  const {adapter,stop,release,client}=await setup();
  await adapter.connect();
  release();
  await vi.advanceTimersByTimeAsync(4000);
  expect(client.idle).not.toHaveBeenCalled();
  await stop();
  expect(quietConfigFrom({}).idleRearm).toBe(false);
  expect(()=>quietConfigFrom({TF_IMAP_IDLE_REARM:"yes"})).toThrow("TF_IMAP_IDLE_REARM");
});
it("retires retries after three busy rounds without ever joining the command queue",async()=>{
 const {adapter,stop,release,client}=await setup();
 for(let round=0;round<3;round++){
   await vi.advanceTimersByTimeAsync(3500);
   await adapter.rearmQuiet();
   await vi.advanceTimersByTimeAsync(0);
 }
 release();
 await vi.advanceTimersByTimeAsync(4000);
 expect(client.idle).not.toHaveBeenCalled();
 await stop();
});
