import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarWriteQueue } from "@ohmail/client-engine/calendar-writes";

/**
 * The new events a provider refused and no calendar has. Once the device has written one down, that alone speaks for it:
 * let go in one window, it leaves every one. `unsent` is what this window saw refused before that, or on a store that
 * writes nothing down; `watched` names those whose words the open form gives back, which are not drawn beside it. Asked
 * at every change too, not only when drawn: the writing down follows the refusal by a moment.
 */
export function neverSaved(
  queue: CalendarWriteQueue,
  unsent: Map<string, EventWithWrites>,
  watched: Set<string>,
): EventWithWrites[] {
  const kept = queue.refusedCreates();
  for (const { record } of kept) if (unsent.delete(record.id)) watched.delete(record.id);
  return [...unsent.values(), ...kept.filter(({ record }) => !watched.has(record.id))];
}
