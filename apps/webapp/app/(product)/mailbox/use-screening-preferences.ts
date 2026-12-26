import { useSettingsStamp } from "@ohmail/app-logic/consent";
import { useEffect, useRef, useState } from "react";
import type { ScreenerOhbox } from "@ohmail/app/settings/screener";
import { NONE, type HostWires, type Payloads } from "@ohmail/app/host";
import { useTravelledChange } from "../../shell/travelled-change";

export function useOhboxPreference(wire: HostWires["screening"]): ScreenerOhbox | null {
  return useScreeningPreference(wire).ohbox;
}

export function useScreeningPreference(wire: HostWires["screening"]) {
  const [offline, setOffline] = useState(false);
  const pending = useRef(false);
  const revision = useRef(0);
  const [preference, setPreference] = useState<Payloads.ScreeningPreference | null>(null);
  const stamp = useSettingsStamp();
  const alive = useRef(false);
  const { heard, note, clear } = useTravelledChange({
    reread: () => wire === NONE ? Promise.reject(new Error("Screening is unavailable")) : wire.read(),
    onRead: setPreference,
  });
  useEffect(() => {
    alive.current = true;
    let current = true;
    if (wire !== NONE)
      void wire
        .read()
        .then((row) => {
          if (current) {
            setOffline(false);
            setPreference(row);
            heard(row, false);
          }
        })
        .catch((failure) => {
          if (current) {
            setPreference(null);
            setOffline(failure?.status === 503);
          }
        });
    return () => {
      current = false;
      alive.current = false;
    };
  }, [wire, heard, stamp]);

  const refresh = () => {
    if (wire === NONE || pending.current) return;
    const request = ++revision.current;
    void wire.read().then((row) => {
      if (!alive.current || request !== revision.current) return;
      setOffline(false);
      setPreference(row);
    }, () => undefined);
  };
  if (wire === NONE || !preference) return { ohbox: null, refresh, offline };
  const write = async (next: Payloads.ScreeningChange) => {
    try {
      pending.current = true;
      revision.current++;
      const row = await wire.change(next);
      if (!alive.current) return { bar: row.ohboxBar, travelled: false };
      setPreference(row);
      return { bar: row.ohboxBar, travelled: heard(row, true) };
    } catch (err) {
      if (alive.current) clear();
      throw err;
    } finally {
      pending.current = false;
    }
  };
  const ohbox: ScreenerOhbox = {
    relevant: preference.ohboxPolicy === "people_only",
    impersonation: preference.impersonationFiling ?? null,
    bar: preference.ohboxBar, defaultBar: preference.defaultBar, note,
    change: async ({ relevant, impersonation }) => (await write({
      ...(relevant === undefined ? {} : { ohboxPolicy: relevant ? "people_only" : "people_and_replied" }),
      ...(impersonation === undefined ? {} : { impersonationFiling: impersonation }),
    })).travelled,
    saveBar: (ohboxBar) => write({ ohboxBar }),
  };
  return { ohbox, refresh, offline };
}

export { useFiledLetters } from "@ohmail/app/settings/screener";
