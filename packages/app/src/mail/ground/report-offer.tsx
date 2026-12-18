import { useEffect, useState } from "react";
import type { ReportBudget } from "@ohmail/app-logic/session/report-events";

type Sender = typeof import("./client-reports.js");
const loadSender = () => import("./client-reports.js");

type Fetch = (path: string, init?: RequestInit) => Promise<Response>;

/** Only a live consent response from a reporting server opens negotiation. */
export function ReportOffer({
  fetch,
  view,
  watch,
  offer,
  agreed,
  load = loadSender,
}: {
  fetch: Fetch;
  view: Window;
  watch?: (listener: (enabled: boolean) => void, check: () => void) => () => void;
  offer: (enabled: boolean) => void;
  agreed: boolean;
  load?: () => Promise<Sender>;
}) {
  const [offered, setOffered] = useState(false);
  const [budget] = useState<ReportBudget>(() => ({ started: false, refused: false, sent: [] }));
  useEffect(() => {
    let current = true;
    let read = 0;
    const check = async () => {
      const mine = ++read;
      try {
        const response = await fetch("/hello");
        const hello = response.ok ? await response.json() : null;
        if (current && mine === read) setOffered(hello?.features?.clientReports === true);
      } catch {
        if (current && mine === read) setOffered(false);
      }
    };
    let unsubscribe: (() => void) | undefined;
    let idle: number | undefined;
    let timer: number | undefined;
    function start() {
      if (!current) return;
      unsubscribe = watch?.((enabled) => {
        read++;
        if (current) setOffered(enabled);
      }, check);
      void check();
      view.addEventListener("pageshow", check);
      view.addEventListener("online", check);
    }
    const frame = view.requestAnimationFrame(() => {
      if (view.requestIdleCallback) idle = view.requestIdleCallback(start, { timeout: 1500 });
      else timer = view.setTimeout(start, 0);
    });
    return () => {
      current = false;
      view.cancelAnimationFrame(frame);
      if (idle !== undefined) view.cancelIdleCallback(idle);
      if (timer !== undefined) view.clearTimeout(timer);
      unsubscribe?.();
      view.removeEventListener("pageshow", check);
      view.removeEventListener("online", check);
    };
  }, [fetch, watch, view]);
  useEffect(() => {
    offer(offered);
    return () => offer(false);
  }, [offer, offered]);
  const [sender, setSender] = useState<Sender>();
  useEffect(() => {
    if (!offered || !agreed || sender) return;
    let current = true;
    void load()
      .then((module) => {
        if (current) setSender(module);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [offered, agreed, sender, load]);
  return offered && agreed && sender ? (
    <sender.ReportSender view={view} fetch={fetch} budget={budget} />
  ) : null;
}
