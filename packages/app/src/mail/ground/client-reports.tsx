import { useEffect, useRef } from "react";
import { reportVisit, startReports, type ReportBudget } from "@ohmail/app-logic/session/report-events";
import { startupMarks } from "@ohmail/app-logic/session/ui-vitals";
import { useMailState } from "@ohmail/app-logic/mail-state";
import { useFrame } from "../../frame/index.js";
import { NONE } from "../../host/index.js";

type Fetch = (path: string, init?: RequestInit) => Promise<Response>;

function deviceOs(view: Window) {
  const platform = view.navigator.userAgent;
  if (/Android/i.test(platform)) return "android";
  if (/iPad|iPhone|iPod/i.test(platform) || (/Macintosh/.test(platform) && view.navigator.maxTouchPoints > 1))
    return "ios";
  if (/Windows/.test(platform)) return "windows";
  if (/Macintosh|Mac OS/.test(platform)) return "macos";
  if (/Linux/.test(platform)) return "linux";
  return "other";
}

export function ReportSender({ fetch, budget, view }: { fetch: Fetch; budget: ReportBudget; view: Window }) {
  const { host, route } = useFrame();
  const { state } = useMailState();
  const place = route.stage?.id === "firstRun" ? "onboarding" : route.place;
  const current = useRef({ place, settled: state.settled });
  const { surface, version } = host.device.build;
  const engine = host.engine;
  const lang = host.device.language === NONE ? "en" : host.device.language.locale;
  useEffect(() => {
    current.current = { place, settled: state.settled };
  }, [place, state.settled]);
  useEffect(() => reportVisit(place), [place]);
  useEffect(() => {
    if (!version || surface === "pairedPage") return;
    const os = deviceOs(view);
    const platform = surface === "phone" ? (os === "ios" ? "ios" : "android") : surface;
    let cancelled = false;
    let stop: (() => void) | undefined;
    void startReports({
      view,
      usable: true,
      offered: true,
      agreed: true,
      fetch,
      budget,
      cancelled: () => cancelled,
      storeFailed: engine.startupStoreFailed,
      duration: startupMarks().listUsable,
      place: current.current.place,
      settled: () => current.current.settled,
      cursorResets: () => engine.cursorResetCount,
      info: { app: "ohmail", surface: platform, version, os, lang: lang === "de" ? "de" : "en" },
    })
      .then((end) => {
        if (cancelled) end();
        else stop = end;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [surface, version, engine, fetch, lang, budget, view]);
  return null;
}
