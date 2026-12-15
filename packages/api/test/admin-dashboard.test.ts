import { PgSelectBuilder } from "drizzle-orm/pg-core";
import { it, expect, vi } from "vitest";
import { accounts, mailboxes, sessions, users } from "@trafficflow/db";
import { adminDbFor } from "@trafficflow/db/cloud";
import type { AccountBatch, AdminDb, SyncRosterPage } from "@trafficflow/services";
import { H, get, seedStaff, staffDeps, auditRows } from "./_staff-fixtures.js";
import { FIXED_NOW } from "./helpers.js";

it("admits three staff reads while another request waits for a free connection", async () => {
  const deps = await staffDeps();
  const staff = await seedStaff(deps);
  const { readConcurrency } = adminDbFor("unused");
  expect(readConcurrency).toBe(3);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const open = vi.fn(async () => {
    await gate;
    return deps.db as unknown as AdminDb;
  });
  const adminDb = Object.assign(open, { readConcurrency });
  const pending = Promise.all(
    Array.from({ length: 4 }, () => H(get("/admin/funnel", staff.token), { ...deps, adminDb })),
  );
  try {
    await vi.waitFor(async () => expect(await auditRows(deps)).toHaveLength(4));
    expect(open).toHaveBeenCalledTimes(3);
  } finally {
    release();
  }
  expect((await pending).map((response) => response.status)).toEqual([200, 200, 200, 200]);
});

it("counts the window and the whole funnel without repeating the three population reads", async () => {
  const deps = await staffDeps();
  const staff = await seedStaff(deps);
  const midweek = new Date(FIXED_NOW);
  midweek.setUTCDate(midweek.getUTCDate() - midweek.getUTCDay() - 3);
  await deps.db.insert(accounts).values(
    [-1, 0, 1].map((offset) => ({
      name: "Signup",
      createdAt: new Date(+midweek + offset * 1000),
    })),
  );
  const reads = vi.spyOn(PgSelectBuilder.prototype, "from");
  const path = `/admin/funnel?from=${midweek.toISOString()}&to=${new Date(+midweek + 1000).toISOString()}`;
  const res = await H(get(path, staff.token), deps);
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.window.signedUp).toBe(1);
  expect(body.signupsByWeek).toMatchObject([{ count: 3 }]);
  expect(body.stages[0].count).toBe(3);
  const tables = reads.mock.calls.map(([table]) => table);
  reads.mockRestore();
  expect(tables.filter((table) => table === accounts).length).toBe(1);
});

it("skips the fleet count when no sync warning needs a percentage", async () => {
  const deps = await staffDeps();
  const staff = await seedStaff(deps);
  const [account] = await deps.db.insert(accounts).values({ name: "Active" }).returning();
  const accountId = account!.id;
  const [user] = await deps.db.insert(users).values({ accountId, email: staff.email }).returning();
  await deps.db.insert(mailboxes).values({
    accountId,
    provider: "imap",
    address: staff.email,
    status: "connected",
    lastSyncAt: FIXED_NOW,
  });
  await deps.db.insert(sessions).values(
    Array.from({ length: 5 }, () => ({
      accountId,
      userId: user!.id,
      familyId: crypto.randomUUID(),
      scope: "full",
      accessExpiresAt: FIXED_NOW,
      refreshExpiresAt: FIXED_NOW,
      lastSeenAt: FIXED_NOW,
      lastSyncedAt: new Date(+FIXED_NOW - 5 * 86400000),
    })),
  );
  const reads = vi.spyOn(PgSelectBuilder.prototype, "from");
  const res = await H(get("/admin/overview", staff.token), deps);
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.alertsUnavailable).toBe(false);
  expect(body.alerts.filter((a: { kind: string }) => a.kind === "session_sync_stale")).toHaveLength(5);
  const tables = reads.mock.calls.map(([table]) => table);
  reads.mockRestore();
  // One lag aggregate, two device probes and one session probe regardless of session count.
  expect(tables.filter((table) => table === mailboxes).length).toBe(4);
});

for (const role of ["ops", "support"] as const) {
  it(`serves only the page's batch names to ${role} under one roster audit`, async () => {
    const deps = await staffDeps();
    const staff = await seedStaff(deps, { roles: [role] });
    const rows = await deps.db
      .insert(accounts)
      .values([{ name: "First" }, { name: "Second" }])
      .returning();
    const id = rows.map((row) => row.id).sort()[0]!;
    await deps.db.insert(users).values({ accountId: id, email: staff.email });
    const read = async (path: string) => {
      const res = await H(get(path, staff.token), deps);
      expect(res.status).toBe(200);
      return res.json();
    };
    const page: SyncRosterPage = await read("/admin/sync-roster?limit=1");
    expect((await auditRows(deps)).map((row) => row.action)).toEqual(["read.sync_roster"]);
    const batch: AccountBatch = await read(`/admin/accounts?ids=${id}`);
    expect(page.names).toEqual(batch.rows.map(({ id, name, ownerEmail }) => ({ id, name, ownerEmail })));
    const last: SyncRosterPage = await read(`/admin/sync-roster?cursor=${page.nextCursor}`);
    expect(last.names.map((row) => row.id)).toEqual(last.rows.map((row) => row.accountId));
  });
}
