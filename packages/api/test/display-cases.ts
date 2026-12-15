import { expect } from "vitest";
import { randomUUID } from "node:crypto";
import { apiRoutes, createApp } from "@trafficflow/api";
import { calendarRoutes } from "@trafficflow/api/calendar";
import { calendarFeed } from "@trafficflow/services/calendar";
import { changeLog, sessions } from "@trafficflow/db";
import { eq } from "drizzle-orm";
import { makeDeps, seedMailbox, seedSession, seedSessionFor, req, FIXED_NOW } from "./helpers.js";

type Rig = Awaited<ReturnType<typeof makeDeps>>;
export async function checkProjection({ db, deps }: Rig) {
  const session = await seedSession(db, { now: FIXED_NOW });
  deps.services = { ...deps.services, calendar: calendarFeed } as never;
  const app = createApp([...apiRoutes, ...calendarRoutes]);
  let bearer = session.token;
  const ask = (path: string, body?: unknown) =>
    app.handle(
      req(body ? "PATCH" : "GET", path, {
        bearer,
        headers: { "Idempotency-Key": randomUUID() },
        body: JSON.stringify(body),
      }),
      { ...deps, session: null },
    );
  const change = (member: string, value: unknown) => ({
    preference: { member, value, mode: "edit", action: "set" },
  });
  expect((await ask("/consent/settings", change("subjectHeading", "each"))).status).toBe(200);
  expect((await (await ask("/consent")).json()).subjectHeading).toBe("each");
  expect((await (await ask("/consent")).json()).uiPreferences.entries.subjectHeading).toMatchObject({
    value: "each",
  });
  expect((await ask("/consent/settings", change("mailOffers", false))).status).toBe(200);
  for (const mode of ["edit", "seed"])
    expect(
      (
        await ask("/consent/settings", {
          preference: { member: "master", mode, action: "set", value: false },
        })
      ).status,
    ).toBe(400);
  const toggle = (action: string, value: string) =>
    ask("/consent/settings", { preference: { member: "mailEvidenceOff", mode: "edit", action, value } });
  const edits = await Promise.all([toggle("add", "calendar"), toggle("add", "data")]);
  expect(edits.map((r) => r.status)).toEqual([200, 200]);
  expect(
    (await (await ask("/calendar/settings")).json()).uiPreferences.entries.mailEvidenceOff.value.sort(),
  ).toEqual(["calendar", "data"]);
  expect((await toggle("remove", "calendar")).status).toBe(200);
  expect((await (await ask("/consent")).json()).uiPreferences.entries.mailEvidenceOff.value).toEqual([
    "data",
  ]);
  const mine = await seedMailbox(db, { accountId: session.accountId });
  const other = await seedSession(db, { now: FIXED_NOW });
  const foreign = await seedMailbox(db, { accountId: other.accountId });
  for (const [id, status] of [
    [mine, 200],
    [foreign, 400],
  ] as const) {
    for (const choice of [
      change("calendarMailboxesOff", [id]),
      change("junkSweep", id + ":2"),
      change("organizingNotice", [JSON.stringify(["stopped", false, [id + ":1"]])]),
    ])
      expect((await ask("/consent/settings", choice)).status, choice.preference.member).toBe(status);
  }
  const calendar = await seedSessionFor(db, { ...session, now: FIXED_NOW, token: "cal." + randomUUID() });
  bearer = calendar.token;
  await db.update(sessions).set({ scope: "calendar" }).where(eq(sessions.id, calendar.sessionId));
  const path = "/calendar/settings";
  for (const [key, value] of [
    ["mailOffers", true],
    ["mailEvidenceOff", ["data"]],
    ["calendarMailboxesOff", []],
  ] as const)
    expect((await ask(path, { ...change(key, value), retryId: randomUUID() })).status).toBe(400);
  const save = { ...change("weekends", false), retryId: randomUUID() };
  expect((await ask(path, save)).status).toBe(200);
  expect((await ask(path, { ...change("mailboxChip", true), retryId: randomUUID() })).status).toBe(400);
  expect((await ask(path, { ...change("weekends", true), retryId: randomUUID() })).status).toBe(200);
  expect((await ask(path, save)).status).toBe(200);
  expect((await (await ask(path)).json()).uiPreferences.entries).toEqual({
    weekends: { value: true, stamp: expect.any(Number) },
  });
}
export async function checkEvents({ db, deps }: Rig) {
  const session = await seedSession(db, { now: FIXED_NOW });
  const app = createApp(apiRoutes);
  const changes = async () =>
    (
      await db
        .select({ type: changeLog.entityType })
        .from(changeLog)
        .where(eq(changeLog.accountId, session.accountId))
    ).filter((row) => row.type === "settings").length;
  for (const [method, path, body] of [
    ["PATCH", "/account/ai", { aiEnabled: false }],
    ["PATCH", "/account/screening", { ohboxPolicy: "people_only" }],
    ["PUT", "/away-responder", { enabled: true, body: "Back Monday." }],
    ["PATCH", "/consent/settings", { themeFace: "paper" }],
  ] as const) {
    const before = await changes();
    const response = await app.handle(
      req(method, path, { bearer: session.token, body: JSON.stringify(body) }),
      { ...deps, session: null },
    );
    expect(response.status, path).toBe(200);
    expect(await changes(), path).toBeGreaterThan(before);
  }
}
