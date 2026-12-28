/**
 * THE DEVICE'S FIRST PAINT, NARROWED as the question is: a person on their side, unread, the days. The store answers
 * the narrowed question by itself; this keeps the device's rows from showing what the question leaves out while the
 * store's page is on its way.
 */
import type { EngineMessage } from "@ohmail/wire";
import type { SearchHit } from "@ohmail/client-engine";
import { letterStampInstant } from "../reader/head-model.js";
import { dayBounds, narrowed, upperDate, type SearchNarrowing } from "./question.js";

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** Without a readable header date the mailbox's record decides; an unreadable header is as good as none. */
export function searchDateOf(m: EngineMessage): string | null {
  if (m.sortAt == null && m.date != null && Number.isFinite(Date.parse(m.date))) return m.date;
  return letterStampInstant(m);
}

function onSide(m: EngineMessage, address: string, dir: "any" | "from" | "to"): boolean {
  // Only the side asked for is read: the sender alone answers a sender question, and a recipient hit answers
  // without opening a second list.
  if (dir === "from") return same(m.from.address, address);
  if (dir === "any" && same(m.from.address, address)) return true;
  // `?? []` as `add` does: an older row may lack `to` and `cc` entirely.
  return (
    (m.to ?? []).some((p) => same(p.address, address)) || (m.cc ?? []).some((p) => same(p.address, address))
  );
}

export function applyNarrowing(
  list: readonly SearchHit[],
  n: SearchNarrowing,
  openId?: string | null,
): readonly SearchHit[] {
  if (!narrowed(n)) return list;
  const matches = narrowingMatch(n, openId);
  return list.filter(({ message }) => matches(message));
}

export function narrowingMatch(
  n: SearchNarrowing,
  openId?: string | null,
): (message: EngineMessage) => boolean {
  const first = n.date?.from ? (dayBounds(n.date.from)?.first ?? null) : null;
  const last = upperDate(n);
  const from = first === null ? null : Date.parse(first);
  const to = last === null ? null : Date.parse(last);
  return (m) => {
    if (n.person !== null && !onSide(m, n.person.address, n.person.dir)) return false;
    if (m.id !== openId && n.unread && !m.unread) return false;
    if (from !== null || to !== null) {
      // A header equal to its sort instant parses once: the fallback would read the same string again.
      const sameTime = m.date != null && m.date === m.sortAt ? Date.parse(m.date) : Number.NaN;
      const at = Number.isFinite(sameTime) ? sameTime : Date.parse(searchDateOf(m) ?? "");
      if (!Number.isFinite(at)) return false;
      if (from !== null && at < from) return false;
      if (to !== null && at > to) return false;
    }
    return true;
  };
}
