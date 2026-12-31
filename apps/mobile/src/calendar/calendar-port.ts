/** Native calendar operations for the connection and the authenticated phone bridge. */
export interface CalendarNative {
  keep(pairing: string, record: string, publication?: string): Promise<boolean>;
  recordPath(pairing: string): string;
  setWidgetAccounts(instances: string[]): Promise<boolean>;
  widgetAppLockEnabled(): boolean;
  widgetLaunchUrl?(): string | null;
  authenticateWidgetAppLock(reason: string): Promise<boolean>;
  setWidgetAppLock(enabled: boolean): Promise<boolean>;
  fenceWidgets(instance: string): Promise<boolean>;
  mailDetailsWanted(instance: string): Promise<boolean>;
  keepMail(instance: string, record: string | null): Promise<boolean>;
  mailTarget(instance: string, generation: string, action: string): string | null;
  setLive(instance: string | null): Promise<boolean>;
  /** Revoke the current snapshot, then issue permission for exactly one replacement. */
  clear(instance: string, publication: string): Promise<boolean>;
  forget(instance: string): Promise<boolean>;
  dayTarget(instance: string, selection: string): string | null;
  target(instance: string, generation: string): { event: string | null; startMs: number } | null;
  permission?(): Promise<"granted" | "denied" | "default">;
  request?(): Promise<"granted" | "denied">;
}
