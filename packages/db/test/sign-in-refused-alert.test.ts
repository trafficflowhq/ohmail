import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { accounts, mailboxes, UNMETERED, UNMETERED_ACCESS, type AccessVerdict } from "@trafficflow/db";
import {
  alertReadersOf, mailboxSignInRefusals, noteRefusedSignIn, refusedSignInsOf, runAlertPass, tendRefusedSignIns, type Alert, type AlertSink,
} from "@trafficflow/db/cloud";
import { makeTestDb } from "../src/testing.js";
import { evaluateAlertsWithScope } from "../src/alerts.js";

/**
 * A PAYING ACCOUNT'S MAILBOX WHOSE SIGN-IN IS REFUSED FOR AN HOUR reaches the operators by the alert they have:
 * how many mailboxes, whose provider and since when, by the account's short id, and never an address or a name.
 */
type Db = Awaited<ReturnType<typeof makeTestDb>>;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T = Date.UTC(2026, 11, 14, 10, 58);
const at = (ms: number) => new Date(T + ms);

type Plan = "active" | "trialing" | "past_due" | "closed" | "fault";
function program(plans: Map<string, Plan>) {
  return {
    access: async (id: string): Promise<AccessVerdict> => {
      const state = plans.get(id) ?? "active";
      if (state === "fault") return UNMETERED_ACCESS;
      const lifecycle = {
        state, closedReason: null, trialEndsAt: null, graceUntil: null, closedAt: null, erasureAt: null, erasedAt: null,
        formerlyPaid: state !== "trialing",
      };
      return state === "closed"
        ? { ok: false, reason: "payment_required", lifecycle }
        : { ok: true, limits: { mailboxes: null, storageBytes: null, canAddMailbox: true, aiEnabled: true }, lifecycle };
    },
  } as never;
}

type Refused = Partial<typeof mailboxes.$inferInsert> & { first?: number; last?: number };
/** An account with mailboxes refused from `first` to `last`, each try noted as the worker does. */
async function account(db: Db, boxes: Refused[]): Promise<string> {
  const [a] = await db.insert(accounts).values({ name: "Brightloom Studio" }).returning();
  for (const { first = 0, last = first + HOUR, ...over } of boxes) {
    const [m] = await db.insert(mailboxes).values({
      accountId: a!.id, provider: "gmail", address: `post-${randomUUID().slice(0, 8)}@brightloom.example`, displayName: "Ana Brightloom",
      status: "error", errorCode: "auth", failedAt: at(first), retryAfter: at(last + MINUTE), lastSyncAt: at(first - 2 * MINUTE), ...over,
    }).returning();
    for (const when of [first, last]) await noteRefusedSignIn(db as never, { accountId: a!.id, mailboxId: m!.id, at: at(when) });
  }
  return a!.id;
}

const alertsAt = async (db: Db, plans: Map<string, Plan>, now: number) => {
  const { alerts, scope } = await evaluateAlertsWithScope(db, { now: at(now), refusedSignIns: refusedSignInsOf(program(plans)) });
  return { mine: alerts.filter((a) => a.kind === "sign_in_refused"), scope };
};

describe("a refused mailbox sign-in as an operator alert", () => {
  it("says the short account id, the count, the provider class and since when, and nothing that names anybody", async () => {
    const db = await makeTestDb();
    const id = await account(db, [{}, { first: 20 * MINUTE, last: 21 * MINUTE, provider: "somebody's own words" }]);
    const { mine } = await alertsAt(db, new Map(), HOUR);
    expect(mine).toHaveLength(1);
    const [a] = mine as [Alert];
    expect(a).toMatchObject({
      key: `sign_in_refused:${id}`, severity: "critical", cls: "incident", count: 2, affectedAccounts: 1, fixHref: `/accounts/${id}`,
      oldestSeconds: 3600, title: `2 mailboxes of paying account ${id.slice(0, 8)} are refused at sign-in`,
    });
    expect(a.detail).toContain("Provider: gmail, other. Refused since 2026-12-14 10:58 UTC.");
    expect(a.title + a.detail).not.toMatch(/@|Brightloom|Ana|own words/);
  });

  it("only an account that pays, only after an hour of tries, only a refused sign-in", async () => {
    const db = await makeTestDb();
    const trial = await account(db, [{}]);
    const closed = await account(db, [{}]);
    const late = await account(db, [{}]);
    await account(db, [{ last: HOUR - 1 }]);
    await account(db, [{ status: "disabled" }]);
    await account(db, [{ errorCode: "connect" }]);
    const plans = new Map<string, Plan>([[trial, "trialing"], [closed, "closed"], [late, "past_due"]]);
    expect((await alertsAt(db, plans, HOUR)).mine.map((a) => a.key)).toEqual([`sign_in_refused:${late}`]);
  });

  it("takes its time only from a mailbox refused for an hour: another one's single old try neither ages it nor quiets it", async () => {
    const db = await makeTestDb();
    await account(db, [{ first: -25 * HOUR, last: -25 * HOUR }, { first: 0 }, { first: 10 * MINUTE }]);
    const { mine } = await alertsAt(db, new Map(), 70 * MINUTE);
    expect(mine).toMatchObject([{ cls: "incident", severity: "critical", count: 3, oldestSeconds: 70 * 60 }]);
    expect(mine[0]!.detail).toContain("Refused since 2026-12-14 10:58 UTC.");
  });

  it("one refused try is no hour of them, also a day after somebody cleared the worker's wait", async () => {
    const db = await makeTestDb();
    const id = await account(db, [{ last: 0 }]);
    await db.update(mailboxes).set({ retryAfter: null });
    await tendRefusedSignIns(db as never, id, at(25 * HOUR));
    expect((await alertsAt(db, new Map(), 25 * HOUR)).mine).toEqual([]);
  });

  it("a completed sync ends it before anybody's pass did, and a mailbox mended by a new password is quiet at once", async () => {
    const db = await makeTestDb();
    await account(db, [{}]);
    await db.update(mailboxes).set({ lastSyncAt: at(2 * HOUR) });
    expect((await alertsAt(db, new Map(), 3 * HOUR)).mine).toEqual([]);
    expect(await db.select({ ended: mailboxSignInRefusals.endedAt }).from(mailboxSignInRefusals)).toEqual([{ ended: null }]);
  });

  it("stands on the board after half a day without waking anybody again, and clears once it is mended", async () => {
    const db = await makeTestDb();
    await account(db, [{}]);
    expect((await alertsAt(db, new Map(), 12 * HOUR)).mine[0]).toMatchObject({ cls: "incident" });
    expect((await alertsAt(db, new Map(), 12 * HOUR + 1)).mine[0]).toMatchObject({ cls: "signal", severity: "warning" });
    expect((await alertsAt(db, new Map(), 40 * 24 * HOUR)).mine[0]).toMatchObject({ cls: "signal" });
    await db.update(mailboxes).set({ status: "connected", errorCode: null, failedAt: null });
    const { mine, scope } = await alertsAt(db, new Map(), 13 * HOUR);
    expect(mine).toEqual([]);
    expect(scope.unread.has("sign_in_refused")).toBe(false);
  });

  it("no reader is unread; a host nobody pays reads clear; a program that does not answer is a partial reading", async () => {
    const db = await makeTestDb();
    const silent = await account(db, [{}]);
    const unread = async (refusedSignIns: Parameters<typeof evaluateAlertsWithScope>[1] extends infer O | undefined
      ? O extends { refusedSignIns?: infer R } ? R : never : never) =>
      (await evaluateAlertsWithScope(db, { now: at(HOUR), refusedSignIns })).scope.unreadReasons.get("sign_in_refused");
    expect(await unread(undefined)).toBe("no_reader");
    expect(refusedSignInsOf(UNMETERED)).toBeNull();
    expect(alertReadersOf(UNMETERED).refusedSignIns).toBeNull();
    expect(await unread(null)).toBeUndefined();
    expect(await unread(refusedSignInsOf(program(new Map([[silent, "fault"]])))!)).toBe("partial");
  });

  it("in production: one mail when it starts, at most one more while it is an incident, none after", async () => {
    const db = await makeTestDb();
    const first = await account(db, [{}]);
    const mailed: Array<[number, string[]]> = [];
    let now = 0;
    const mail: AlertSink = {
      name: "mail", channel: "mail",
      notify: async (alerts) => { mailed.push([now, alerts.map((a) => a.key)]); return true; },
    } as AlertSink;
    const step = 10 * MINUTE;
    let second = "";
    for (now = HOUR; now <= 48 * HOUR; now += step) {
      if (now === 3 * HOUR) second = await account(db, [{ first: 2 * HOUR }]);
      await runAlertPass(db, {
        now: at(now), sinks: [mail], driver: "worker", shards: [], environment: "production",
        refusedSignIns: refusedSignInsOf(program(new Map())),
      });
    }
    const about = (id: string) => mailed.filter(([, keys]) => keys.includes(`sign_in_refused:${id}`)).map(([when]) => when);
    expect(about(first)[0]).toBeLessThanOrEqual(HOUR + 2 * step);
    expect(about(second).length).toBeGreaterThanOrEqual(1);
    for (const id of [first, second]) {
      expect(about(id).length, String(about(id))).toBeLessThanOrEqual(2);
      expect(Math.max(...about(id))).toBeLessThanOrEqual(14 * HOUR);
    }
  });
});
