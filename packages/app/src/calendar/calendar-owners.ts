import { labelKey } from "@ohmail/app-logic/text";

/**
 * The account label for each calendar whose name repeats (by labelKey) across the list.
 * Unique names, blank owners and owners equal to the name by that key are omitted.
 */
export function calendarOwners(
  calendars: readonly { id: string; name: string; connectionId: string }[],
  owner: (connectionId: string) => string | undefined,
): Map<string, string> {
  const counts = new Map<string, number>();
  for (const calendar of calendars) {
    const key = labelKey(calendar.name);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const spoken = new Map<string, string>();
  for (const calendar of calendars) {
    const key = labelKey(calendar.name);
    if ((counts.get(key) ?? 0) < 2) continue;
    const label = owner(calendar.connectionId)?.trim();
    if (label && labelKey(label) !== key) spoken.set(calendar.id, label);
  }
  return spoken;
}
