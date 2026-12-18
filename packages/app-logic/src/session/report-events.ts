import type { ReportInfo, ReportKind } from "@trafficflow/core/client-reports";

type Source = {
  error(error: unknown): void;
  event(kind: ReportKind, code: string): void;
  visit(place: string): void;
};
let source: Source | undefined;

export function listenForReports(next: Source) {
  source = next;
  return () => {
    if (source === next) source = undefined;
  };
}
export function reportError(error: unknown) {
  source?.error(error);
}
export function reportAction(code: string) {
  if (!source) return;
  switch (code) {
    case "mail_send":
      code = "send";
      break;
    case "message_delete":
      code = "trash";
      break;
    case "draft_resolve":
      code = "draft_conflict";
      break;
  }
  source.event("action_failed", code);
}
export function reportTimeout(kind: "open" | "switch") {
  source?.event("stuck", kind + "_timeout");
}
export function reportVisit(place: string) {
  source?.visit(place);
}

export interface ReportBudget {
  started: boolean;
  sent: number[];
  refused: boolean;
}

export interface ReportOptions {
  view?: Window;
  usable: boolean;
  offered?: boolean;
  agreed?: boolean;
  fetch: (path: string, init: RequestInit) => Promise<Response>;
  info: ReportInfo;
  place?: string;
  storeFailed?: boolean;
  duration?: number | null;
  settled?: () => boolean;
  cursorResets?: () => number;
  cancelled?: () => boolean;
  budget?: ReportBudget;
}

export async function startReports(options: ReportOptions, load = () => import("./fault-reports.js")) {
  if (options.budget?.refused || !options.usable || !options.offered || !options.agreed) return () => {};
  const { sendReports } = await load();
  return options.cancelled?.() ? () => {} : sendReports(options);
}
