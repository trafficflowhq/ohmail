import type { CalendarConnectionRecord } from "@ohmail/wire";
import type { MirrorStore } from "./store.js";

// A feed tail can withdraw a provider without changing any mirrored record.
// Readers (including an open editor) keep the connection object they read.
// Associate it with this mirror's current answer without altering the copy
// stored on disk or requiring the server to publish another row.
const positions = new WeakMap<CalendarConnectionRecord, CalendarCapabilityPosition>();

export function hasCalendarCapabilities(
  connection: CalendarConnectionRecord | undefined,
): connection is CalendarConnectionRecord & { capabilities: readonly string[] } {
  if (connection?.capabilities === undefined) return false;
  const position = positions.get(connection);
  return !position || position.includes(connection.provider);
}

export class CalendarCapabilityPosition {
  private providers: readonly string[] = [];
  private stamp = -1;

  includes(provider: string): boolean {
    return this.providers.includes(provider);
  }

  follow(store: MirrorStore, providers: readonly string[] = []): boolean {
    const changed =
      providers.length !== this.providers.length || providers.some((name) => !this.includes(name));
    this.providers = providers;
    const stamp = store.stampOf("calendar_connection");
    if (stamp !== this.stamp) {
      this.stamp = stamp;
      for (const row of store.list<CalendarConnectionRecord | null>("calendar_connection")) {
        if (row?.capabilities !== undefined) positions.set(row, this);
      }
    }
    return changed;
  }
}
