import type { TailSectionName } from "../cycle-tail-plan.js";
import { jitter } from "./quiet-turn.js";

/** One walk may yield to many visits. Keep its reasons separate from the next walk. */
export class QuietTail {
  private marks = new Map<string, ReadonlySet<string>>();
  private known = new Set<string>();
  private deadlines = new Map<string, number>();
  private current = new Set<string>();
  private retry = new Map<string,Set<TailSectionName>>();
  private next = new Map<string,Set<TailSectionName>>();
  private continuous?: () => boolean;
  private started?: () => boolean;

  constructor(private readonly max: number, private checkpoint: () => (()=>boolean) | undefined,
    private random = Math.random) {}

  begin(accounts: readonly string[], dirty: ReadonlySet<string>, now: number) {
    const gap = !this.continuous?.();
    this.marks.clear();
    this.known = new Set(gap ? [] : this.deadlines.keys());
    this.started = this.checkpoint();
    this.current = new Set(dirty);
    const live = new Set(accounts);
    for(const account of this.deadlines.keys()) if(!live.has(account)) this.deadlines.delete(account);
    for(const account of accounts) {
      if(gap || !this.deadlines.has(account) || now >= this.deadlines.get(account)!) {
        this.current.add(account);
        this.deadlines.set(account,now + Math.max(60000,jitter(this.max,this.random)));
      }
    }
  }
  // Only these two jobs have permanent account completion marks.
  // A failed hint, a missing mark or an interrupted walk uses the ordinary claim.
  async marked(account: string, section: TailSectionName, load: () => Promise<ReadonlySet<string>>) {
    if (!this.started?.() || !this.known.has(account)
      || (section !== "gate_release" && section !== "list_address_backfill")) return false;
    if (!this.marks.has(account)) {
      const done = await load().catch(() => new Set<string>());
      this.marks.set(account, done);
    }
    return this.marks.get(account)!.has(section);
  }
  due(account: string, section: TailSectionName) {
    return !this.started?.() || this.current.has(account) || !this.deadlines.has(account)
      || this.retry.get(account)?.has(section) === true;
  }
  owe(account: string, section: TailSectionName) {
    const retry=this.next.get(account) ?? new Set<TailSectionName>();
    retry.add(section);
    this.next.set(account,retry);
  }
  finish() {
    this.retry=this.next;
    this.next=new Map();
    this.continuous=this.started;
  }
}
