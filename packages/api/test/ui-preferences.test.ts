import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { apiRoutes, createApp } from "@trafficflow/api";
import { eq } from "drizzle-orm";
import { carryDialect } from "@trafficflow/db/dialect";
import {
  accountSettings,
  mailboxes,
  mailboxFolders,
  sessions,
  lockSettingsStamp,
  type LedgerTx,
} from "@trafficflow/db";
import { makeDeps, req, seedSession, seedSessionFor, seedMailbox, FIXED_NOW } from "./helpers.js";

const app = createApp(apiRoutes);
it("shares explicit choices, preserves later edits on replay and keeps reset distinct from absence", async () => {
  const { db, deps } = await makeDeps();
  const first = await seedSession(db, { now: FIXED_NOW });
  const other = await seedSession(db, { now: FIXED_NOW });
  const get = async (bearer = first.token) =>
    (await (await app.handle(req("GET", "/consent", { bearer }), { ...deps, session: null })).json())
      .uiPreferences;
  const send = (preference: unknown, id: string = randomUUID(), bearer = first.token) =>
    app.handle(
      req("PATCH", "/consent/settings", {
        bearer,
        headers: { "Idempotency-Key": id },
        body: JSON.stringify({ preference }),
      }),
      { ...deps, session: null },
    );
  expect(await get()).toEqual({ version: 1, entries: {} });
  const id = randomUUID();
  const edit = { member: "tagsEnabled", action: "set", value: false, mode: "edit" };
  const seed = { ...edit, mode: "seed", member: "foldersOpen", value: true };
  const racing = await Promise.all([send(seed), send({ ...seed, mode: "edit", value: false })]);
  expect(racing.map((r) => r.status)).toEqual([200, 200]);
  expect((await get()).entries.foldersOpen.value).toBe(false);
  const response = await send(edit, id);
  expect(response.status).toBe(200);
  const original = await response.json();
  expect(original.value).toBe(false);
  expect((await send({ ...edit, value: true, mode: "seed" })).status).toBe(200);
  expect((await get()).entries.tagsEnabled).toEqual(original);
  const reset = await (await send({ member: "tagsEnabled", action: "reset", mode: "edit" })).json();
  expect(reset.value).toBeNull();
  expect(reset.stamp).toBeGreaterThan(original.stamp);
  expect(await (await send(edit, id)).json()).toEqual(original);
  expect((await send(edit)).status).toBe(200);
  expect((await get(other.token)).entries).toEqual({});
  const box = await seedMailbox(db, {
    accountId: first.accountId,
    folders: [{ folder: "Design" }, { folder: "Design/Notes" }],
  });
  const folders = await db.select().from(mailboxFolders).where(eq(mailboxFolders.mailboxId, box));
  const ids = folders.map((f) => f.id);
  const pin = { member: "folderPins", action: "pin", value: ids[1], mode: "edit" };
  expect((await send(pin, randomUUID(), other.token)).status).toBe(400);
  const calendar = await seedSession(db, { now: FIXED_NOW, token: "cal." + randomUUID() });
  await db.update(sessions).set({ scope: "calendar" }).where(eq(sessions.id, calendar.sessionId));
  expect((await send(edit, randomUUID(), calendar.token)).status).toBe(403);
  expect((await send(pin)).status).toBe(200);
  expect((await send({ ...pin, value: ids[0] })).status).toBe(200);
  expect((await get()).entries.folderPins.value).toEqual([ids[1], ids[0]]);
  expect((await send({ ...pin, action: "unpin" })).status).toBe(200);
  expect((await get()).entries.folderPins.value).toEqual([ids[0]]);
  expect((await send({ ...pin, member: "folderBranches", action: "expand" })).status).toBe(200);
  expect((await get()).entries.folderBranches.value).toEqual([ids[1]]);
  expect((await send({ ...pin, mode: "seed", action: "set", value: [ids[0], ids[0]] })).status).toBe(400);
  expect((await send({ ...edit, value: "x".repeat(66000) })).status).toBe(413);
  for (const wrong of [
    { ...edit, stamp: 1 },
    { ...edit, value: "false" },
    { ...edit, member: "constructor" },
    { ...edit, member: "threadOrder" },
    { ...edit, member: "folderPins", action: "pin", value: randomUUID() },
  ]) {
    expect((await send(wrong)).status).toBe(400);
  }
});

it("repairs an unreadable document on the first queued edit and exposes the receipt to another session", async () => {
  const { db, deps } = await makeDeps();
  const first = await seedSession(db, { now: FIXED_NOW });
  const second = await seedSessionFor(db, { ...first, now: FIXED_NOW, token: randomUUID() });
  const uiPreferences = { entries: { unreadable: true } };
  await db
    .insert(accountSettings)
    .values({ accountId: first.accountId, updatedAt: FIXED_NOW, uiPreferences })
    .onConflictDoUpdate({ target: accountSettings.accountId, set: { uiPreferences } });
  const response = await app.handle(
    req("PATCH", "/consent/settings", {
      bearer: first.token,
      headers: { "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        preference: { member: "tagsEnabled", mode: "edit", action: "set", value: false, ifUnchanged: null },
      }),
    }),
    { ...deps, session: null },
  );
  expect(response.status).toBe(200);
  const other = await app.handle(req("GET", "/consent", { bearer: second.token }), {
    ...deps,
    session: null,
  });
  expect((await other.json()).uiPreferences.entries.tagsEnabled).toEqual(await response.json());
});

it("fences folder work both before and after the first settings write", async () => {
  const { db } = await makeDeps();
  const { accountId } = await seedSession(db, { now: FIXED_NOW });
  const fence = () =>
    db.transaction(async (tx) => {
      await lockSettingsStamp(carryDialect(db, tx) as LedgerTx, accountId, FIXED_NOW, "existing");
      return tx
        .select({ id: accountSettings.accountId })
        .from(accountSettings)
        .where(eq(accountSettings.accountId, accountId));
    });
  await db.delete(accountSettings).where(eq(accountSettings.accountId, accountId));
  expect(await fence()).toEqual([]);
  await db.insert(accountSettings).values({ accountId, updatedAt: FIXED_NOW });
  expect(await fence()).toEqual([{ id: accountId }]);
});

async function preferenceSession() {
  const { db, deps } = await makeDeps();
  const session = await seedSession(db, { now: FIXED_NOW });
  const send = (preference: unknown) =>
    app.handle(
      req("PATCH", "/consent/settings", {
        bearer: session.token,
        headers: { "Idempotency-Key": randomUUID() },
        body: JSON.stringify({ preference }),
      }),
      { ...deps, session: null },
    );
  return { db, session, send };
}

it("ignores purged and foreign mailboxes only when seeding device choices", async () => {
  const { db, session, send } = await preferenceSession();
  const live = await seedMailbox(db, { accountId: session.accountId });
  const purged = await seedMailbox(db, { accountId: session.accountId });
  await db.delete(mailboxes).where(eq(mailboxes.id, purged));
  const other = await seedSession(db, { now: FIXED_NOW });
  const foreign = await seedMailbox(db, { accountId: other.accountId });
  const calendar = { member: "calendarMailboxesOff", action: "set" };
  for (const missing of [purged, foreign]) {
    const edit = await send({ ...calendar, mode: "edit", value: [live, missing] });
    expect(edit.status).toBe(400);
  }
  const seed = await send({ ...calendar, mode: "seed", value: [purged, live, foreign] });
  expect(seed.status).toBe(200);
  expect((await seed.json()).value).toEqual([live]);

  const keep = JSON.stringify(["never_agreed", false, [live]]);
  const group = JSON.stringify(["stopped", false, [live, purged].sort()]);
  const notice = await send({
    member: "organizingNotice",
    action: "set",
    mode: "seed",
    value: [keep, group],
  });
  expect(notice.status).toBe(200);
  expect((await notice.json()).value).toEqual([keep]);
});

for (const mode of ["seed", "edit"]) {
  for (const member of ["calendarMailboxesOff", "organizingNotice"]) {
    it(`keeps live choices and drops removed mailboxes during ${member} ${mode}`, async () => {
      const { db, session, send } = await preferenceSession();
      const live = await seedMailbox(db, { accountId: session.accountId });
      const removed = await seedMailbox(db, { accountId: session.accountId });
      await db.update(mailboxes).set({ erasedAt: FIXED_NOW }).where(eq(mailboxes.id, removed));
      const [keep, drop] =
        member === "calendarMailboxesOff"
          ? ([live, removed] as const)
          : ([
              JSON.stringify(["never_agreed", false, [live]]),
              JSON.stringify(["stopped", false, [removed]]),
            ] as const);
      const res = await send({ member, mode, action: "set", value: [keep, drop] });
      expect(res.status).toBe(200);
      expect((await res.json()).value).toEqual([keep]);
      if (mode === "edit") {
        const add = await send({ member, mode, action: "add", value: drop });
        expect(add.status).toBe(200);
        expect((await add.json()).value).toEqual([keep]);
      }
      const [row] = await db
        .select()
        .from(accountSettings)
        .where(eq(accountSettings.accountId, session.accountId));
      expect(row?.uiPreferences).toMatchObject({ entries: { [member]: { value: [keep] } } });
    });
  }
  it(`refuses to ${mode} over a newer preference document`, async () => {
    const { db, session, send } = await preferenceSession();
    const uiPreferences = {
      version: 2,
      entries: { tagsEnabled: { value: false, stamp: 5 }, palette: { value: "nord", stamp: 5 } },
    };
    await db
      .insert(accountSettings)
      .values({ accountId: session.accountId, updatedAt: FIXED_NOW, uiPreferences })
      .onConflictDoUpdate({ target: accountSettings.accountId, set: { uiPreferences } });
    const res = await send({ member: "searchSort", mode, action: "set", value: "sender" });
    const [row] = await db
      .select()
      .from(accountSettings)
      .where(eq(accountSettings.accountId, session.accountId));
    expect(res.status).toBe(409);
    expect(row?.uiPreferences).toEqual(uiPreferences);
  });
}
