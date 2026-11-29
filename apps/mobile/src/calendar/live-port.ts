import type { ServerProfileStore } from "../state/servers";
import type { CalendarNative } from "./calendar-port";

import { readMailWidgetRecord } from "./mail-widget-record";

type NativeLifecycle = Pick<CalendarNative, "setLive" | "forget">;

/** The connection revokes admission before awaiting a native cleanup. */
export class CalendarAdmission {
  private accessLocked = false;
  private work: Promise<unknown> = Promise.resolve();
  private current: { instance: string; ready: boolean } | null = null;

  allows(instance: string): boolean {
    return this.current?.instance === instance && this.current.ready;
  }

  private queue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.work.then(operation);
    this.work = result.catch(() => undefined);
    return result;
  }

  async setAccessLocked(native: Pick<CalendarNative, "setLive">, locked: boolean): Promise<boolean> {
    this.accessLocked = locked;
    if (!locked) return true;
    this.current = null;
    return this.queue(() => native.setLive(null));
  }

  async open(native: NativeLifecycle, instance: string): Promise<void> {
    if (this.accessLocked || this.current?.instance === instance) return;
    const opening = { instance, ready: false };
    this.current = opening;
    await this.queue(async () => {
      if (this.accessLocked || this.current !== opening) return;
      try {
        opening.ready = await native.setLive(instance);
      } finally {
        if (!opening.ready && this.current === opening) this.current = null;
      }
    });
  }

  keepMail(native: Pick<CalendarNative, "keepMail">, instance: string, value: unknown, freshness?: { checkedAt: number; offline: boolean }): Promise<boolean> {
    if (!this.allows(instance)) return Promise.resolve(false);
    const record = value === null ? null : readMailWidgetRecord(value);
    if (value !== null && record === null) return Promise.resolve(false);
    return native.keepMail(instance, record === null ? null : JSON.stringify(freshness ? { ...record, freshness } : record));
  }

  async close(native: NativeLifecycle): Promise<boolean> {
    this.current = null;
    return this.queue(() => native.setLive(null));
  }

  fenceWidgets(native: Pick<CalendarNative, "fenceWidgets">, instance: string): Promise<boolean> {
    if (this.current?.instance === instance) this.current = null;
    return this.queue(() => native.fenceWidgets(instance));
  }

  async revoke(native: NativeLifecycle, instance: string): Promise<boolean> {
    if (this.current?.instance === instance) this.current = null;
    return this.queue(() => native.forget(instance));
  }
}

/** The selected profile can recover only after every durable account wipe has settled. */
export async function calendarProfileMayRecover(
  profiles: Pick<ServerProfileStore, "active" | "pendingWipes">, instance: string,
): Promise<boolean> {
  return (await profiles.active())?.id === instance && (await profiles.pendingWipes()).length === 0;
}
