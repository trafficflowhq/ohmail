import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { runAlertPass, type AlertSink } from "../src/alerts.js";
import { renderDigestMail } from "../src/alert-mail.js";
import { digestOnlyRepeats, renderDigestInput, type AlertDigest, type DigestRow } from "../src/alert-mail-policy.js";
import { alertState } from "../src/schema.js";
import { makeTestDb } from "../src/testing.js";

/**
 * THE SUMMARY OF WHAT ONLY STANDS. One warning stood for eight weeks and was mailed every day, so nobody read the
 * mail any more. It is listed daily for three days, then once a week; what opens, clears or is critical speaks at once.
 */
type Db = Awaited<ReturnType<typeof makeTestDb>>;
const NOW = new Date(Date.UTC(2026, 11, 1, 12));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);

async function world(sent: number, rows: { key: string; severity?: string; opened: number; cleared?: number }[]) {
  const db: Db = await makeTestDb();
  await db.insert(alertState).values({
    alertKey: "mail:digest", kind: "mail_policy", severity: "warning", cls: "signal",
    resolvedAt: new Date(0), notifiedAt: ago(sent), notifyCount: 0,
  });
  await db.insert(alertState).values(rows.map((r) => ({
    alertKey: r.key, kind: "signal_source_dark", severity: r.severity ?? "warning", cls: "incident" as const,
    title: "The error rate of the service has not been measured", openedAt: ago(r.opened),
    lastSeenAt: ago(r.cleared ?? HOUR), resolvedAt: r.cleared === undefined ? null : ago(r.cleared), notifyCount: 1,
  })));
  const digests: AlertDigest[] = [];
  const mail: AlertSink = {
    name: "mail", channel: "mail", async notify() { return true; },
    async notifyDigest(d) { digests.push(d); return true; },
  };
  await runAlertPass(db, { now: NOW, sinks: [mail], shards: [] });
  const [clock] = await db.select().from(alertState).where(eq(alertState.alertKey, "mail:digest"));
  return { digests, clock: clock!.notifiedAt };
}

describe("a warning that only stands", () => {
  it("is listed on its second day", async () => {
    const { digests } = await world(DAY, [{ key: "a", opened: 2 * DAY, cleared: 2 * HOUR }]);
    expect(digests).toHaveLength(1);
  });

  it("clears after weeks: the next summary says so", async () => {
    const { digests } = await world(DAY, [{ key: "a", opened: 40 * DAY, cleared: 2 * HOUR }]);
    expect(digests[0]!.lines.map((l) => [l.key, l.resolvedAt !== null])).toEqual([["a", true]]);
  });
});

const row = (over: Partial<DigestRow>): DigestRow => ({
  key: "signal_source_dark:railway:service", kind: "signal_source_dark", severity: "warning",
  title: "The error rate of the service has not been measured for 55d 1h", openedAt: ago(55 * DAY), resolvedAt: null, ...over,
});

describe("does a window only repeat the last summary", () => {
  it("one old warning, listed yesterday: yes", () => expect(digestOnlyRepeats([row({})], ago(DAY), NOW)).toBe(true));
  it("a week later: it is said again", () => expect(digestOnlyRepeats([row({})], ago(7 * DAY), NOW)).toBe(false));
  it("in its first three days: every day", () =>
    expect(digestOnlyRepeats([row({ openedAt: ago(2 * DAY) })], ago(DAY), NOW)).toBe(false));
  it("critical: every day", () =>
    expect(digestOnlyRepeats([row({ severity: "critical" })], ago(DAY), NOW)).toBe(false));
  it("beside it one that opened since: at once", () =>
    expect(digestOnlyRepeats([row({}), row({ key: "b", openedAt: ago(3 * HOUR) })], ago(DAY), NOW)).toBe(false));
  it("beside it one that cleared since: at once", () =>
    expect(digestOnlyRepeats([row({}), row({ key: "b", resolvedAt: ago(HOUR) })], ago(DAY), NOW)).toBe(false));
});

describe("what the summary says", () => {
  const mail = renderDigestMail(
    renderDigestInput([row({}), row({ key: "b", title: null, severity: "critical", openedAt: ago(5 * HOUR), resolvedAt: ago(HOUR) })],
      ago(DAY), NOW),
    "production", "https://admin.example.test/",
  );

  it("names each incident, how long and since when, in words and without its internal key", () => {
    expect(mail.text).toContain("Warning: The error rate of the service has not been measured for 55d 1h\n  Open for 55 days, since 7 October 2026, 12:00 UTC.");
    expect(mail.text).toContain("Critical: signal source dark\n  Cleared 1 December 2026, 11:00 UTC, after 4 hours.");
    for (const body of [mail.text, mail.html]) {
      expect(body).not.toContain("signal_source_dark");
      expect(body).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    }
  });

  it("does not say its subject again: the mail program stands it above", () => {
    expect(mail.text).not.toContain(mail.subject);
    expect(mail.html.replace(/<title>.*<\/title>/, "")).not.toContain("daily alert summary");
  });
});
