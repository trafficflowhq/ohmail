import {
  isReportBatch,
  reportCodes,
  reportFields,
  REPORT_BYTES,
  REPORT_EVENTS_MAX,
  REPORT_COUNT_MAX,
  type ReportEvent,
  type ReportKind,
  type ReportScreen,
  type ReportTiming,
} from "@trafficflow/core/client-reports";
import { listenForReports, type ReportOptions } from "./report-events.js";

const minimumInterval = 75000;

function screenOf(place: string): ReportScreen {
  const screen = reportFields.screen.find((name) => name === place);
  if (screen) return screen;
  switch (place) {
    case "agenda":
      return "calendar_agenda";
    case "day":
    case "week":
    case "month":
      return "calendar_grid";
    case "write":
      return "composer";
    case "read":
      return "reader";
    case "action":
      return "needs_action";
    default:
      return "other";
  }
}
function timing(ms: number): ReportTiming {
  const index = [250, 500, 1000, 2000, 5000, 10000].findIndex((bound) => ms < bound);
  return reportFields.timing[index] ?? "gte10s";
}

/** What a browser says when a size changes twice within one picture: nothing failed. */
const RESIZE_NOTICES = [
  "ResizeObserver loop completed with undelivered notifications.",
  "ResizeObserver loop limit exceeded",
];

/* Name a fault: the list's own name if the name is one, a failed view import as ChunkLoadError,
   a refusal whose code says network as NetworkError, any other error object as Error, else other. */
function codeOfFault(value: unknown): string {
  try {
    const code = (value as { code?: unknown }).code;
    if (value instanceof Error || value instanceof DOMException) {
      const known = reportCodes.error.find((name) => name === value.name);
      if (known) return known;
      if (value.name === "ViewLoadFailed") return "ChunkLoadError";
      if (code === "network") return "NetworkError";
      return "Error";
    }
    if (code === "network") return "NetworkError";
  } catch {
    /* A rejection can be any object; reading it may throw. */
  }
  return "other";
}

function checkScreen(view: Window, event: (kind: ReportKind, code: string) => void) {
  if (view.document.hidden) return;
  const start = performance.now();
  if (view.document.querySelector(".oh-railfoot-tools[data-loading],.oh-railfoot-tools[data-progress]"))
    event("stuck", "activity_60s");
  if (performance.now() - start >= 5) return;
  const control = view.document.querySelector<HTMLElement>(
    ':is(dialog[open],[role="dialog"],form) .oh-button[data-kind="ink"]:not(:disabled)',
  );
  if (!control || performance.now() - start >= 5) return;
  const rect = control.getBoundingClientRect();
  if (performance.now() - start >= 5) return;
  if (!control.contains(view.document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)))
    event("layout", "primary_hidden");
}

export function sendReports(options: ReportOptions) {
  const { view } = options;
  let screen = screenOf(options.place ?? "");
  let stopped = false;
  const queue: ReportEvent[] = [];
  const budget = options.budget ?? { started: false, sent: [] as number[], refused: false };
  let resets = options.cursorResets?.() ?? 0;
  function event(k: ReportKind, code: string, t?: ReportTiming) {
    if (stopped) return;
    const c = reportCodes[k].find((value) => value === code);
    if (!c) return;
    const same = queue.find((e) => e.k === k && e.c === c && e.s === screen && e.t === t);
    if (same) same.n = Math.min(REPORT_COUNT_MAX, same.n + 1);
    else if (queue.length < REPORT_EVENTS_MAX)
      queue.push({ k, c, s: screen, ...(t ? { t } : {}), n: 1 } as ReportEvent);
  }
  function error(value: unknown) {
    event("error", codeOfFault(value));
  }
  function flush() {
    if (stopped) return;
    const count = options.cursorResets?.() ?? 0;
    if (count > resets) event("stuck", "cursor_reset");
    resets = count;
    const now = Date.now();
    const sent = (budget.sent = budget.sent.filter((at) => now - at < 3600000));
    if (!queue.length || sent.length >= 12 || now - (sent.at(-1) ?? -Infinity) < minimumInterval) return;
    const batch = { ...options.info, v: 1, events: queue.splice(0) };
    if (!isReportBatch(batch)) return;
    let body = JSON.stringify(batch);
    // Closed words are ASCII. Drop the tail if twenty long events would exceed the wire limit.
    while (body.length > REPORT_BYTES) {
      batch.events.pop();
      body = JSON.stringify(batch);
    }
    sent.push(now);
    if (batch.events.some((e) => e.k === "start")) budget.started = true;
    void options
      .fetch("/reports/client", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        keepalive: true,
        redirect: "error",
        referrerPolicy: "no-referrer",
      })
      .then((response) => {
        if ([401, 403, 404].includes(response.status)) {
          budget.refused = true;
          stop();
        }
      })
      .catch(() => {});
  }
  const hidden = () => {
    if (view?.document.visibilityState === "hidden") flush();
  };
  const fault = (e: ErrorEvent) => {
    if (RESIZE_NOTICES.includes(e.message)) return;
    error(e.error);
  };
  const rejection = (e: PromiseRejectionEvent) => error(e.reason);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idle: number | undefined;
  function check() {
    if (view && !stopped && options.settled?.() !== false) checkScreen(view, event);
  }
  function visit(place: string) {
    screen = screenOf(place);
    if (!view) return;
    clearTimeout(timer);
    if (idle !== undefined) view.cancelIdleCallback?.(idle);
    timer = setTimeout(() => {
      if (view.requestIdleCallback)
        idle = view.requestIdleCallback((deadline) => {
          if (deadline.timeRemaining() >= 5) check();
        });
      else check();
    }, 60000);
  }
  const detach = listenForReports({ error, event, visit });
  if (!budget.started) {
    event("start", "cold", options.duration == null ? undefined : timing(options.duration));
    if (options.storeFailed) event("start_failed", "store");
  }
  visit(options.place ?? "");
  const every = setInterval(flush, minimumInterval + Math.floor(Math.random() * 10000));
  if (view) {
    view.addEventListener("error", fault);
    view.addEventListener("unhandledrejection", rejection);
    view.document.addEventListener("visibilitychange", hidden);
  }
  function stop() {
    stopped = true;
    queue.length = 0;
    detach();
    clearInterval(every);
    clearTimeout(timer);
    if (view) {
      if (idle !== undefined) view.cancelIdleCallback?.(idle);
      view.removeEventListener("error", fault);
      view.removeEventListener("unhandledrejection", rejection);
      view.document.removeEventListener("visibilitychange", hidden);
    }
  }
  return stop;
}
