import { useEffect, useMemo, useRef, useState } from "react";
import type { CalendarStage, EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import { wayOfConnection } from "@ohmail/app-logic/calendar/setup";
import { clockTimeAt, type CalendarConnectionRecord } from "@ohmail/app-logic/calendar";
import type { Text } from "../text/index.js";

type Timing = { since: number; key?: string; until?: number };
export type Mark = "device" | "server" | "warn";
export type Status = { text: string; failed: boolean; mark?: Mark; confirmed?: boolean };

/** The retry a copy may promise: a server retry whose time is still ahead of the wall clock. */
function retryAhead(stage: CalendarStage, wallNow: number): number | null {
  if (stage.at !== "server" || stage.wait !== "retry" || !stage.nextAt) return null;
  const again = Date.parse(stage.nextAt);
  return Number.isFinite(again) && again > wallNow ? again : null;
}

/** Time the whole change, including the handoff to the server. A missing mark is never a confirmation. */
export function useSaveTimes(events: readonly EventWithWrites[], enabled: boolean) {
  const prior = useRef(new Map<string, Timing>());
  const [revision, tick] = useState(0);
  const { next, wake, visible } = useMemo(() => {
    void revision;
    // Monotonic: a wall-clock correction must not freeze or skip the wait.
    const now = performance.now();
    const wallNow = Date.now();
    const next = new Map<string, Timing>();
    let wake = Infinity;
    function observe(id: string, stage?: CalendarStage) {
      if (!stage || (stage.at === "device" && stage.wait === "undo")) return;
      const old = prior.current.get(id);
      if (stage.at === "provider") {
        if (!old || old.key !== stage.key || now - old.since < 2000) return;
        const until = old.until ?? now + 3000;
        if (now < until) {
          next.set(id, { ...old, until });
          wake = Math.min(wake, until);
        }
        return;
      }
      const key = stage.at === "server" ? stage.key : undefined;
      const same = old && !old.until && (!old.key || old.key === key);
      const since = same ? old.since : now;
      next.set(id, { since, key });
      if (now < since + 2000) wake = Math.min(wake, since + 2000);
      const retry = retryAhead(stage, wallNow);
      if (retry !== null) wake = Math.min(wake, now + Math.min(retry - wallNow, 2147483647));
    }
    if (enabled)
      for (const item of events) {
        observe(item.record.id, item.stage);
        for (const change of [...(item.answers ?? []), ...(item.occurrenceEdits ?? [])])
          observe(item.record.id + "@" + change.at, change.stage);
      }
    return {
      next,
      wake,
      visible: (id: string) => {
        const entry = next.get(id);
        return !!entry && now - entry.since >= 2000;
      },
    };
  }, [events, enabled, revision]);
  useEffect(() => {
    prior.current = next;
    if (!Number.isFinite(wake)) return;
    const timer = setTimeout(() => tick((n) => n + 1), Math.max(0, wake - performance.now()));
    return () => clearTimeout(timer);
  }, [next, wake]);
  return visible;
}

export function saveStatus(
  stage: CalendarStage,
  visible: boolean,
  connection: CalendarConnectionRecord | undefined,
  name: string,
  t: Text,
  accounts: Text,
  zone: string,
): Status | null {
  if (!visible) return null;
  if (stage.at === "device")
    return stage.wait === "undo"
      ? null
      : {
          mark: "device",
          failed: false,
          text: t(stage.wait === "offline" ? "deviceOffline" : "deviceSending"),
        };
  const way = connection && wayOfConnection(connection);
  const provider =
    way === "google"
      ? t("googleCalendar")
      : way === "microsoft"
        ? t("outlook")
        : way === "icloud"
          ? accounts("way.icloud")
          : name;
  if (stage.at === "provider")
    return { text: t("providerSaved", { provider }), failed: false, confirmed: true };
  const retry = retryAhead(stage, Date.now());
  const text =
    stage.wait === "checking"
      ? t("replyUnconfirmed")
      : retry !== null
        ? t("serverRetry", {
            provider,
            time: clockTimeAt(retry, zone),
          })
        : t("serverWaiting", { provider });
  return { mark: "server", failed: false, text };
}
