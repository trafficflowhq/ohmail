import { sameQuietFolders, type QuietSnapshot } from "@trafficflow/core/adapters/imap";
import { meter, type reasons } from "../cost-meter.js";
import type { QuietMode } from "../config.js";
import type { PendingRead } from "./visit-reads.js";

export const visitProof = {
  folder_ops: "operations", junk_rescue: "rescues", news_fold: "legacy folder",
  news_repair: "repair continuation", junk_restore: "restore clock or continuation",
  junk_gone: "proved folder", trash_gone: "proved folder", storage_refill: "refill clock",
  invitation_backfill: "completed scan", blank_repair: "settled repair", own_mail_release: "completed drain",
  junk_allowed: "lift clock",
  junk_sweep: "sweep", sensitive_fp_backfill: "repaired", agree_sweep: "promotion cursor",
  screener_impersonation: "senders heard from",
} as const;

export interface QuietMemory extends QuietSnapshot {
  signal: number;
  continuous: () => boolean;
  lease: string;
  due: number;
  lights: number;
  junk?: string | null;
  trash?: string | null;
  metered?: boolean;
}

export function jitter(max: number, random = Math.random) {
  return Math.floor(max * (0.8 + 0.2 * random()));
}

export function lightStart(pending: Pick<PendingRead,"at">, list: Pick<QuietSnapshot,"at">) {
  return Math.min(pending.at, list.at);
}

export function freshPending(answer: PendingRead | undefined, account: string, box: string, now: number) {
  return !answer || answer.accountId !== account || answer.at > now || now - answer.at > 5000 ||
    !answer.mailboxes.has(box) || [...answer.mailboxes.values()].some(Boolean);
}

export function verdict(input: {
  now: number; settled: boolean; pending: boolean; signal: number; lease: string | null;
  fullMs: number; last: QuietMemory | undefined; current: QuietSnapshot | undefined;
}) {
  const {last, current, now} = input;
  if (!input.settled || input.pending) return "busy";
  if (!last || !current || !input.lease || last.lease !== input.lease || current.connection !== last.connection) return "first";
  if (!last.continuous() || last.signal !== input.signal) return "listener";
  if (current.events !== last.events || !sameQuietFolders(last.folders, current.folders)) return "provider";
  if (current.selectedInbox) return "selected";
  if (now < last.at || now >= last.due) return "floor";
  if (last.lights >= Math.ceil(input.fullMs / 60000) + 1) return "count";
  return "light";
}

type Rule = "turn" | "tail";
type Pass = typeof reasons[number];
export class QuietAudit {
  private readonly warnedUntil = new Map<string, number>();

  private firstWarning(rule: Rule, pass: Pass, accountId: string) {
    const now = Date.now();
    // Entries expire in insertion order. Never send the account to the logger.
    for (const [key, until] of this.warnedUntil) {
      if (until > now) break;
      this.warnedUntil.delete(key);
    }
    const key = rule + ":" + pass + ":" + accountId;
    if (this.warnedUntil.has(key)) return false;
    this.warnedUntil.set(key, now + 60 * 60 * 1000);
    return true;
  }

  constructor(
    private readonly warn: (rule: Rule, pass: Pass) => void,
    private random = Math.random,
    readonly tripped = new Set<Rule>(),
    private readonly disagreement?: (rule: Rule, pass: Pass) => void,
  ) {}
  position(rule: Rule, mode: QuietMode) {
    if (mode === "off") return "run";
    if (mode === "shadow" || this.tripped.has(rule)) return "shadow";
    return this.random() < 1/20 ? "audit" : "skip";
  }
  async compare<T>(rule: Rule, check: "shadow" | "audit", pass: Pass, accountId: string, run: () => Promise<T>, changed?: () => void, mailboxId?: string) {
    const m = meter();
    if (!m) return run();
    const sample = {worked:false};
    try {
      return await m.comparison.run(sample, run);
    } catch (err) {
      sample.worked = true;
      throw err;
    } finally {
      if (sample.worked) {
        changed?.();
        m.discrepancy(rule === "turn"
          ? check === "shadow" ? "would_skip_but_changed" : "light_audit_changed"
          : check === "shadow" ? "tail_would_skip_but_worked" : "tail_audit_worked", pass);
        const report = check === "shadow" ? this.disagreement : this.tripped.has(rule) ? undefined : this.warn;
        if (check === "audit") this.tripped.add(rule);
        if (report && this.firstWarning(rule, pass, accountId)) report(rule, pass);
      } else if (rule === "turn") m.agreeQuiet(mailboxId);
    }
  }
}
