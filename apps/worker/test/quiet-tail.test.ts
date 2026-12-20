import { expect,it,vi } from "vitest";
import { TAIL_SECTION_PLAN } from "../src/cycle-tail-plan.js";
import { QuietTail } from "../src/start/quiet-tail.js";
import { QuietAudit } from "../src/start/quiet-turn.js";
import { startMeter,meter } from "../src/cost-meter.js";
import {quietConfigFrom} from "../src/config.js";

it("classifies every section and leaves time-based work on the clock",()=>{
  for(const section of TAIL_SECTION_PLAN)expect(["clock","change"]).toContain(section.need);
  const clocks=TAIL_SECTION_PLAN.filter(s=>s.need==="clock").map(s=>s.name);
  expect(clocks).toEqual(expect.arrayContaining(["rule_retro","needs_action","screener_auto_suggest","workflow","storage_stats"]));
  expect(quietConfigFrom({})).toMatchObject({quietTail:"off",quietTailFloorMs:300000});
  for(const value of ["59999","600001"])expect(()=>quietConfigFrom({TF_QUIET_TAIL_FLOOR_MS:value})).toThrow("TF_QUIET_TAIL_FLOOR_MS");
});
it("remembers changes across slices, forces first, retry, listener gap and deadline",()=>{
  let live=true;
  const dirty=new Set<string>();
  const tail=new QuietTail(60000,()=>()=>live,()=>1);
  const start=(at:number)=>tail.begin(["a","b"],dirty,at);
  const due=(account="a")=>tail.due(account,"gate_release");
  start(0);
  expect(due()).toBe(true);
  tail.finish();
  start(100);
  expect(due()).toBe(false);
  tail.owe("a","gate_release");
  tail.finish();
  start(200);
  expect(due()).toBe(true);
  expect(due("b")).toBe(false);
  tail.finish();
  dirty.add("b");
  start(300);
  expect(due("b")).toBe(true);
  tail.finish();
  start(60000);
  expect(due()).toBe(true);
  tail.finish();
  live=false;
  start(61000);
  expect(due()).toBe(true);
});
it("trips the tail independently when an audit does work",async()=>{
  const stop=startMeter(true,0);
  try{
    const warn=vi.fn(), audit=new QuietAudit(warn,()=>0);
    const sectionReason="tail.gate_release";
    const work=async()=>meter()?.statement("delete");
    await audit.compare("tail","audit",sectionReason,"account",work);
    expect(meter()!.window().tail_audit_worked[sectionReason]).toBe(1);
    expect(audit.position("tail","on")).toBe("shadow");
    await audit.compare("tail","shadow",sectionReason,"account",work);
    expect(meter()!.window().tail_would_skip_but_worked[sectionReason]).toBe(1);
    expect(audit.position("turn","on")).toBe("audit");
  }finally{stop()}
});
it("reads completed immutable marks once per walk and still claims missing or rearmed work",async()=>{
  const tail=new QuietTail(300000,()=>()=>true,()=>1);
  const load=vi.fn(async()=>new Set(["gate_release","ohbox_tidy"]));
  const gate=()=>tail.marked("account","gate_release",load);
  tail.begin(["account"],new Set(),0);
  expect(await gate()).toBe(false);
  tail.finish();
  tail.begin(["account"],new Set(["account"]),1);
  expect(await gate()).toBe(true);
  expect(await tail.marked("account","list_address_backfill",load)).toBe(false);
  expect(await tail.marked("account","ohbox_tidy",load)).toBe(false);
  expect(load).toHaveBeenCalledTimes(1);
  tail.finish();
  tail.begin(["account"],new Set(),2);
  load.mockRejectedValueOnce(Error("unavailable"));
  expect(await gate()).toBe(false);
  expect(load).toHaveBeenCalledTimes(2);
});
