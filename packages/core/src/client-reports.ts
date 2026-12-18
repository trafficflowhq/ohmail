export const reportKeys = {
  body: ["v", "app", "surface", "os", "version", "lang", "events"],
  event: ["k", "c", "s", "t", "n"],
} as const;
export const reportCodes = {
  start: ["cold", "warm", "resume"],
  start_failed: ["chunk", "engine", "bridge", "store", "session", "unknown"],
  error: [
    "TypeError",
    "RangeError",
    "SyntaxError",
    "ChunkLoadError",
    "AbortError",
    "QuotaExceededError",
    "SecurityError",
    "NetworkError",
    "Error",
    "other",
  ],
  action_failed: [
    "send",
    "archive",
    "move",
    "trash",
    "open_letter",
    "search",
    "pull",
    "attach",
    "screener_decide",
    "draft_save",
    "draft_conflict",
    "cal_save",
    "cal_delete",
    "cal_refused",
    "settings_save",
  ],
  stuck: [
    "pending_old",
    "activity_60s",
    "count_mismatch",
    "cursor_reset",
    "open_timeout",
    "switch_timeout",
    "outbox_old",
  ],
  layout: ["primary_hidden", "row_overflow"],
} as const;
export const reportFields = {
  app: ["ohmail", "ohcal"],
  surface: ["web", "desktop", "ios", "android"],
  os: ["linux", "macos", "windows", "ios", "android", "other"],
  lang: ["en", "de"],
  screen: [
    "ohbox",
    "folder",
    "reader",
    "composer",
    "screener",
    "needs_action",
    "search",
    "calendar_agenda",
    "calendar_grid",
    "event_form",
    "settings",
    "onboarding",
    "other",
  ],
  timing: ["lt250", "lt500", "lt1s", "lt2s", "lt5s", "lt10s", "gte10s"],
} as const;
export type ReportKind = keyof typeof reportCodes;
export type ReportScreen = (typeof reportFields.screen)[number];
export type ReportTiming = (typeof reportFields.timing)[number];
export type ReportEvent = {
  [K in ReportKind]: {
    k: K;
    c: (typeof reportCodes)[K][number];
    s: ReportScreen;
    t?: ReportTiming;
    n: number;
  };
}[ReportKind];
export type ReportInfo = {
  [K in Exclude<keyof typeof reportFields, "screen" | "timing">]: (typeof reportFields)[K][number];
} & { version: string };
export type ReportBatch = ReportInfo & { v: 1; events: ReportEvent[] };
export const REPORT_BYTES = 2048;
export const REPORT_EVENTS_MAX = 20;
export const REPORT_COUNT_MAX = 50;

function object(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key))
  );
}
function member(options: readonly string[], value: unknown) {
  return typeof value === "string" && options.includes(value);
}
function validEvent(event: unknown): event is ReportEvent {
  if (!object(event, reportKeys.event)) return false;
  const { k, c, s, t, n } = event;
  return (
    typeof k === "string" &&
    Object.hasOwn(reportCodes, k) &&
    member(reportCodes[k as ReportKind], c) &&
    member(reportFields.screen, s) &&
    (!("t" in event) || member(reportFields.timing, t)) &&
    typeof n === "number" &&
    Number.isInteger(n) &&
    n >= 1 &&
    n <= REPORT_COUNT_MAX
  );
}
export function isReportBatch(body: unknown): body is ReportBatch {
  if (!object(body, reportKeys.body)) return false;
  const { app, surface, os, version, lang, events } = body;
  return (
    body.v === 1 &&
    member(reportFields.app, app) &&
    member(reportFields.surface, surface) &&
    member(reportFields.os, os) &&
    member(reportFields.lang, lang) &&
    typeof version === "string" &&
    /^[0-9]{1,4}[.][0-9]{1,4}[.][0-9]{1,4}$/.test(version) &&
    Array.isArray(events) &&
    events.length > 0 &&
    events.length <= REPORT_EVENTS_MAX &&
    events.every(validEvent)
  );
}
