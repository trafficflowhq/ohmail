import type { ReactNode } from "react";
import { useFrame } from "../../frame/index.js";
import { NONE } from "../../host/index.js";
import { NotificationsContext } from "../notifications/summary.js";
import { useNotificationSettings, type NotificationPreferences } from "./use-notification-settings.js";

/** Reconcile the stored wake preference once on entry to Settings, including visits to General. */
export function BrowserSettingsAbove({
  children,
  preferences,
}: {
  readonly children: ReactNode;
  preferences: NotificationPreferences;
}) {
  const { host, route } = useFrame();
  const door = host.device.notifications;
  const scope = host.session.scope;
  const activeScope =
    door !== NONE && (!door.liveNoticeScope || door.liveNoticeScope() === scope) ? scope : null;
  const model = useNotificationSettings(door, activeScope, route.sub === "notifications", preferences);
  const calendarChoices =
    host.wires.calendar === NONE || door === NONE
      ? undefined
      : door.choices?.(door.liveNoticeScope?.() === scope ? scope : null);
  return (
    <NotificationsContext.Provider value={{ ...model, calendarChoices }}>
      {children}
    </NotificationsContext.Provider>
  );
}
