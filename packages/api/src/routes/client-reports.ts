import { REPORT_BYTES, isReportBatch } from "@trafficflow/core/client-reports";
import type { Tx } from "@trafficflow/db";
import { clientIdentityOf, reportsEnabled } from "../client-identity.js";
import { BodyOverCeilingError, readBodyWithin } from "../body-ceiling.js";
import { jsonResponse } from "../responses.js";
import type { Route } from "../router.js";

const minute = 60000;
export function reportLimiter() {
  const entries = new Map<string, number[]>();
  let recent: number[] = [];
  function remember(key: string, times: number[], now: number) {
    entries.delete(key);
    if (entries.size >= 10000) entries.delete(entries.keys().next().value!);
    entries.set(key, [...times, now]);
  }
  return {
    size: () => entries.size,
    take(account: string, session: string, now: number) {
      if (recent.length === 600 && now - recent[0]! < minute) return false;
      const live = (key: string) => (entries.get(key) ?? []).filter((t) => now - t < 60 * minute);
      const a = "account:" + account;
      const s = "session:" + session;
      const times = live(s);
      if (times.length >= 12 || now - (times.at(-1) ?? -Infinity) < minute) return false;
      const total = live(a);
      if (total.length >= 60) return false;
      remember(a, total, now);
      remember(s, times, now);
      recent = recent.filter((t) => now - t < minute);
      recent.push(now);
      return true;
    },
  };
}
const limit = reportLimiter();
function refuse(status: number, code: string) {
  return jsonResponse({ error: { code, message: "Report unavailable" } }, { status });
}
export const clientReportRoutes: Route[] = [
  {
    method: "POST",
    pattern: "/reports/client",
    cost: "work",
    relay: true,
    replay: "counted",
    options: { bodyMaxBytes: REPORT_BYTES },
    handler: async (req, deps) => {
      if (!deps.clientReports || !reportsEnabled(deps.hello, clientIdentityOf(req.headers).clientKind)) {
        return refuse(404, "reports_off");
      }
      let body;
      try {
        const bytes = await readBodyWithin(req, REPORT_BYTES);
        body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      } catch (error) {
        return refuse(error instanceof BodyOverCeilingError ? 413 : 400, "report_refused");
      }
      if (!isReportBatch(body)) return refuse(400, "report_refused");
      const { accountId, sessionId } = deps.session!;
      const now = deps.now();
      if (!limit.take(accountId, sessionId, +now)) return refuse(429, "rate_limited");
      try {
        const accepted = await deps.clientReports(deps.db as unknown as Tx, accountId, now, body);
        return accepted ? new Response(null, { status: 204 }) : refuse(403, "reports_not_agreed");
      } catch {
        // Driver exceptions can include query parameters. Never forward one to request logging.
        return refuse(503, "report_unavailable");
      }
    },
  },
];
