/**
 * PREVIEWING WITHOUT WASTING THE ROUTER: the count a rule change states must not change when the
 * order of the two checks flips — movement first, router second, and only for mail that can move.
 * A local copy of the old loop compares the numbers over seeded rows; a forwarding spy compares
 * how many times the router is asked.
 */
import type { EngineMessage, Folder, RuleEntity as RuleDTO } from "@ohmail/wire";
import { FOLDER_OF_VIEW, refileWouldMove, retroWalkWouldMove, walkOwed } from "@ohmail/client-engine";
import { describe, expect, it, vi } from "vitest";
import * as audit from "../src/press/sender-audit.js";
import { pileOf, rulePastMail } from "../src/press/rule-past-mail.js";

const rule = (over: Partial<RuleDTO> = {}): RuleDTO => ({
  id: "r-1",
  kind: "sender",
  match: "knock@door.test",
  destination: "ohmail/Screened",
  priority: 0,
  provenance: "promoted",
  enabled: true,
  stats: { hits: 0, lastHitAt: null, demotions: 0 },
  createdAt: "2026-09-12T10:00:00.000Z",
  updatedAt: "2026-09-12T10:00:00.000Z",
  ...over,
});

const msg = (id: string, over: Partial<EngineMessage> = {}): EngineMessage =>
  ({
    id,
    from: { name: "K", address: "knock@door.test" },
    to: [],
    cc: [],
    subject: "hello",
    snippet: "",
    date: "2026-09-12T08:00:00.000Z",
    folder: "ohmail/Screened",
    flags: [],
    ...over,
  }) as unknown as EngineMessage;

const PLACES: readonly Folder[] = Object.values(FOLDER_OF_VIEW);

/** The loop as it stood before: router first, movement after. The router call goes through the
 *  module namespace so a spy counts it here too. */
function oldLoop(
  rule: RuleDTO,
  rules: readonly RuleDTO[],
  messages: readonly EngineMessage[],
  destination: Folder | null,
  walked: ReadonlySet<string> | null = null,
): number | null {
  if (
    rule.kind === "header" ||
    (rule.bodyContains ?? "").replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g, "") !== ""
  )
    return null;
  const after =
    destination === null ? rules : rules.map((r) => (r.id === rule.id ? { ...r, destination } : r));
  const enabled = after.filter((r) => r.enabled);
  const from = pileOf(rule);
  const would = walkOwed(rule)
    ? retroWalkWouldMove
    : (m: EngineMessage, p: Folder) => refileWouldMove(m, from, p);
  let n = 0;
  for (const m of messages) {
    if (walked !== null && !walked.has(m.mailboxId)) continue;
    if (audit.routedRule(enabled, m)?.id !== rule.id) continue;
    const movable = destination === null ? PLACES.some((p) => would(m, p)) : would(m, destination);
    if (movable) n += 1;
  }
  return n;
}

let seed = 17;
const draw = (n: number): number => {
  seed = (seed * 16807) % 2147483647;
  return seed % n;
};

const SENDERS = ["knock@door.test", "ring@bell.test", "post@post.test"] as const;
const FOLDERS = ["ohmail/Screened", "INBOX", "ohmail/News", "ohmail/Receipts"] as const;

/** Seeded rows: many rows across two mailboxes, varying sender, folder, parked state and subject. */
function seededRows(): EngineMessage[] {
  const rows: EngineMessage[] = [];
  for (let set = 0; set < 24; set++) {
    for (let row = 0; row < 30; row++) {
      rows.push(
        msg(`m-${set}-${row}`, {
          mailboxId: draw(2) === 0 ? "mb-one" : "mb-two",
          from: { name: "S", address: SENDERS[draw(3)]! },
          folder: FOLDERS[draw(4)]!,
          subject: draw(5) === 0 ? "invoice 7" : "hello",
          ...(draw(4) === 0 ? { triage: { state: "parked" } } : {}),
        } as Partial<EngineMessage>),
      );
    }
  }
  return rows;
}

describe("rulePastMail preview order", () => {
  const rows = seededRows();
  const base = rule();
  const competing = rule({
    id: "r-2",
    match: "knock@door.test",
    destination: "ohmail/Receipts",
    subjectContains: "invoice",
    priority: 5,
  });
  const owed = rule({
    retro: { requestedAt: "2026-09-12T10:00:00.000Z", doneAt: null, from: null },
  });

  it("counts the same as the old loop over seeded rows, in every shape", () => {
    const shaped: [RuleDTO, readonly RuleDTO[], Folder | null, ReadonlySet<string> | null][] = [
      [base, [base], null, null],
      [base, [base], "INBOX", null],
      [base, [base], null, new Set(["mb-one"])],
      [base, [base], "INBOX", new Set(["mb-one"])],
      [base, [base, competing], null, null],
      [base, [base, competing], "INBOX", new Set(["mb-one"])],
      [competing, [base, competing], null, null],
      [owed, [owed], null, null],
      [owed, [owed], "INBOX", new Set(["mb-two"])],
    ];
    for (const [target, list, destination, walked] of shaped) {
      expect(rulePastMail(target, list, rows, destination, walked)).toBe(
        oldLoop(target, list, rows, destination, walked),
      );
    }
  });

  it("asks the router only for mail that can move", () => {
    const ten = [
      msg("screened"),
      ...Array.from({ length: 9 }, (_, i) => msg(`inbox-${i}`, { folder: "INBOX" })),
    ];
    const spy = vi.spyOn(audit, "routedRule");
    try {
      const now = rulePastMail(base, [base], ten, "INBOX");
      expect(now).toBe(1);
      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockClear();
      const before = oldLoop(base, [base], ten, "INBOX");
      expect(before).toBe(1);
      expect(spy).toHaveBeenCalledTimes(10);
    } finally {
      spy.mockRestore();
    }
  });

  it("answers null where the mirror cannot evaluate the rule, as the old loop does", () => {
    const header = rule({ kind: "header", match: "list-id:x" });
    const body = rule({ bodyContains: "invoice" });
    for (const target of [header, body]) {
      expect(rulePastMail(target, [target], rows, "INBOX")).toBeNull();
      expect(oldLoop(target, [target], rows, "INBOX")).toBeNull();
    }
  });
});
