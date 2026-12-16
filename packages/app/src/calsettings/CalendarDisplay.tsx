import { useMemo, useCallback, useContext, useEffect, useLayoutEffect, type ReactNode } from "react";
import type { CalendarSetupPort } from "@ohmail/app-logic/calendar/setup";
import { useSharedCalendarSettings } from "./settings-read.js";
import { DisplayZone } from "../text/reader.js";
import { adoptNoticeChoices } from "@ohmail/app-logic/notices/browser-channels";
import {
  calendarMember,
  preferenceValues,
  usePreferences,
  readUiPreferences,
  type PreferenceOperation,
} from "@ohmail/app-logic/consent";
import { FrameContext, useFrame } from "../frame/commands.js";
import {
  CalendarDeviceContext,
  CalendarPreferences,
  CALENDAR_DEVICE_START,
  useCalendarDevice,
  type CalendarDeviceSettings,
} from "./device.js";

export function CalendarDisplay({
  setup,
  children,
}: {
  setup: CalendarSetupPort | "none";
  children: ReactNode;
}) {
  const reading = useSharedCalendarSettings();
  const opening = useContext(FrameContext)?.openingView;
  const { host, product } = useFrame();
  const device = useCalendarDevice();
  const restricted = host.capabilities.products === "calendar";
  const save = setup === "none" ? "none" : setup.saveSettings;
  const send = useCallback(
    async (preference: PreferenceOperation, retryId: string) => {
      if (save === "none") throw new Error("Calendar settings unavailable");
      const result = await save({ preference, retryId });
      const entry = readUiPreferences(result.uiPreferences).entries[preference.member];
      if (!entry) throw new Error("Missing calendar preference");
      return entry;
    },
    [save],
  );
  const { view, accept } = usePreferences(
    host.session.scope,
    save === "none" ? undefined : send,
    true,
    device?.legacy,
    restricted,
  );
  useEffect(() => {
    if (view)
      adoptNoticeChoices(
        host.session.scope,
        view.values,
        host.capabilities.products === "calendar" && host.device.build.surface === "phone",
      );
  }, [host, view]);
  const doc = reading?.said?.uiPreferences;
  useEffect(() => {
    if (doc) accept?.(doc);
  }, [accept, doc, reading?.said]);
  const values = useMemo(() => view?.values ?? preferenceValues(doc), [doc, view]);
  const projection = useMemo(
    () => view ?? (doc ? { values, change: () => {}, rejected: false } : null),
    [view, doc, values],
  );
  const settings = useMemo(() => {
    const settings = { ...(device?.settings ?? CALENDAR_DEVICE_START) };
    for (const key of Object.keys(settings) as (keyof CalendarDeviceSettings)[]) {
      if (!calendarMember(key, restricted)) continue;
      const value = values[key];
      if (value !== undefined) Object.assign(settings, { [key]: key === "zone" && !value ? null : value });
    }
    return settings;
  }, [device, values, restricted]);
  const account = view
    ? {
        settings,
        change(patch: Partial<CalendarDeviceSettings>) {
          const local: Partial<CalendarDeviceSettings> = {};
          for (const member of Object.keys(patch) as (keyof CalendarDeviceSettings)[]) {
            const value = patch[member];
            // A calendar-only account cannot store mail choices. Keep those on this device.
            if (!calendarMember(member, restricted)) {
              Object.assign(local, { [member]: value });
              continue;
            }
            if ((member === "mailEvidenceOff" || member === "calendarMailboxesOff") && Array.isArray(value)) {
              const before = settings[member];
              for (const id of new Set([...before, ...value])) {
                const add = value.includes(id);
                if (add !== before.includes(id))
                  view.change({ member, mode: "edit", action: add ? "add" : "remove", value: id });
              }
            } else if (value === null) view.change({ member, mode: "edit", action: "reset" });
            else if (value !== undefined)
              view.change({
                member,
                mode: "edit",
                action: "set",
                value: typeof value === "object" ? [...value] : value,
              });
          }
          return Object.keys(local).length === 0 || !!device?.change(local);
        },
      }
    : doc
      ? { settings, change: () => false }
      : device;

  const opensIn = values.opensIn;
  useLayoutEffect(() => {
    if (!opening) return;
    opening.current = opensIn === undefined ? null : settings.opensIn;
    return () => {
      opening.current = null;
    };
  }, [opening, opensIn, settings.opensIn]);
  return (
    <CalendarPreferences.Provider value={projection}>
      <CalendarDeviceContext.Provider value={account}>
        <DisplayZone.Provider value={product === "cal" ? settings.zone : null}>
          {children}
        </DisplayZone.Provider>
      </CalendarDeviceContext.Provider>
    </CalendarPreferences.Provider>
  );
}
