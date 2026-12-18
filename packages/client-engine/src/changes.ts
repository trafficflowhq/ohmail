import type { CalendarAct, CalendarEventRecord, CalendarProposalAct } from "@ohmail/wire";

/** Shared resources can pass each other. An exclusive change waits for either kind. */
interface Chain {
  exclusive: string[];
  shared: string[];
}

/** Scan in press order. A blocked follower also fences its own dependants. */
export function nextReady<Row>(
  rows: readonly Row[],
  now: number,
  chainOf: (row: Row) => Chain | null,
  gates: { until: (row: Row) => number; globalUntil: number },
): { ready?: Row; wakeAt?: number } {
  if (gates.globalUntil > now) return { wakeAt: gates.globalUntil };
  const exclusive = new Set<string>();
  const all = new Set<string>();
  let wakeAt: number | undefined;
  for (const row of rows) {
    const until = gates.until(row);
    if (wakeAt === undefined && until <= now) return { ready: row };
    const chain = chainOf(row);
    if (!chain) {
      wakeAt ??= until;
      break;
    }
    const blocked = chain.exclusive.some((key) => all.has(key)) || chain.shared.some((key) => exclusive.has(key));
    if (!blocked) {
      if (until <= now) return { ready: row };
      wakeAt = Math.min(wakeAt ?? until, until);
    }
    for (const key of chain.exclusive) {
      exclusive.add(key);
      all.add(key);
    }
    for (const key of chain.shared) all.add(key);
  }
  return wakeAt === undefined ? {} : { wakeAt };
}

type Press = { key: string; act: CalendarAct | CalendarProposalAct };

/** Only moves reserve a whole calendar. Ordinary edits on it can proceed independently. */
export function calendarChains(rows: readonly Press[], lookup: (id: string) => CalendarEventRecord | undefined) {
  const created = new Map<string, string>();
  for (const { act } of rows) {
    if (act.kind === "calendar_event_create") created.set(act.eventId, act.calendarId);
  }
  return ({ key, act }: Press): Chain | null => {
    if (act.kind === "calendar_write_retry" || act.kind === "calendar_write_dismiss") return null;
    const id = "recordId" in act ? act.recordId : act.eventId;
    const event = lookup(id);
    const calendar = event?.calendarId ?? created.get(id);
    if (!id || !calendar || (!event?.uid && !created.has(id))) return null;
    const exclusive = [`event:${id}`, `press:${key}`];
    if ("after" in act && act.after) exclusive.push(`press:${act.after}`);
    if (event?.uid) exclusive.push(`series:${event.uid}`);
    if (act.kind === "calendar_event_update" && act.scope?.kind === "following") {
      exclusive.push(`event:${act.scope.newEventId}`);
    }
    if (act.kind === "calendar_event_move") {
      if (!act.toCalendarId) return null;
      exclusive.push(`calendar:${calendar}`, `calendar:${act.toCalendarId}`);
      return { exclusive, shared: [] };
    }
    return { exclusive, shared: [`calendar:${calendar}`] };
  };
}
