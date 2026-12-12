import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { SettingsDTO } from "@ohmail/wire";
import {
  isActionSettings,
  setActionSwitch,
  useActionHolds,
  useActionSwitch,
  type ActionWire,
} from "@ohmail/app-logic/action";
import { useDemoMode, useEngineOrNull } from "@ohmail/app-logic/engine";
import { useFrame } from "../frame/commands.js";
import { NONE } from "../host/index.js";

/** The host's wire for Action, where it carries one; none in the demo. */
export function useActionWire(): ActionWire | null {
  const { host } = useFrame();
  const demo = useDemoMode();
  const wire = host.wires.screening;
  const { engine } = host;
  return useMemo(() => {
    if (demo || wire === NONE) return null;
    const { readNeedsAction, changeNeedsAction } = wire;
    if (!readNeedsAction || !changeNeedsAction) return null;
    return {
      read: async () => {
        const view = await readNeedsAction.call(wire);
        if (!isActionSettings(view)) throw new Error("The Action settings were unreadable");
        return view;
      },
      change: async (edit) => {
        const view = await changeNeedsAction.call(wire, edit);
        if (!isActionSettings(view)) throw new Error("The Action settings were unreadable");
        void engine.syncAfterExternalEdit().catch(() => {
          /* the next poll catches up */
        });
        return view;
      },
    };
  }, [demo, engine, wire]);
}

/** The one synced settings record, also where the sheet is drawn without a mail engine. */
export function useSyncedActionSettings() {
  const engine = useEngineOrNull();
  const subscribe = useCallback((notify: () => void) => engine?.subscribe(notify) ?? (() => {}), [engine]);
  const read = useCallback(() => engine?.read().list<SettingsDTO>("settings")[0] ?? null, [engine]);
  return useSyncExternalStore(subscribe, read, () => null);
}

/** Use the mirror's answer, the settings door's answer, or the presence of a lift while both are unknown. */
export function useActionVisibility(): { shown: boolean; on: boolean | null } {
  const { host } = useFrame();
  const scope = host.session.scope;
  const wire = useActionWire();
  const settings = useSyncedActionSettings();
  const synced = typeof settings?.needsActionOn === "boolean" ? settings.needsActionOn : null;
  const excluded = settings?.needsActionExcluded;
  const local = useActionSwitch(scope, synced === null ? (wire?.read ?? null) : null);
  useEffect(() => {
    if (scope !== null && synced !== null) setActionSwitch(scope, synced, excluded);
  }, [scope, synced, excluded]);
  const holds = useActionHolds();
  const on = synced ?? local;
  return { shown: on ?? holds, on };
}
