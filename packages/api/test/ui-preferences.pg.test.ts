import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { it, expect } from "vitest";
import { createApp, apiRoutes } from "@trafficflow/api";
import { dbFor, deleteAccount, throttleKeysFor } from "@trafficflow/services";
import { accountSettings, mailboxes, mailboxFolders, sessions } from "@trafficflow/db";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { makeDeps, req, seedSession, seedMailbox, FIXED_NOW } from "./helpers.js";

it.skipIf(!(await realPgAvailable()))(
  "serializes first choices, imports and pin edits under the account fence",
  async () => {
    await runMigrations(PG_TEST_URL);
    const a = makeOwnedDb(PG_TEST_URL),
      b = makeOwnedDb(PG_TEST_URL);
    try {
      const app = createApp(apiRoutes);
      const left = await makeDeps(FIXED_NOW, {}, { db: a.db });
      const right = await makeDeps(FIXED_NOW, {}, { db: b.db });
      const first = await seedSession(a.db, { now: FIXED_NOW });
      const other = await seedSession(a.db, { now: FIXED_NOW });
      const calendar = await seedSession(a.db, { now: FIXED_NOW, token: "cal." + randomUUID() });
      const send = (
        side: typeof left,
        preference: unknown,
        bearer = first.token,
        id: string = randomUUID(),
      ) =>
        app.handle(
          req("PATCH", "/consent/settings", {
            bearer,
            headers: { "Idempotency-Key": id },
            body: JSON.stringify({ preference }),
          }),
          { ...side.deps, session: null },
        );
      const read = async () =>
        (
          await (
            await app.handle(req("GET", "/consent", { bearer: first.token }), { ...left.deps, session: null })
          ).json()
        ).uiPreferences.entries;
      const tags = { member: "tagsEnabled", action: "set", mode: "edit", value: false };
      const order = { ...tags, member: "threadOrder", value: "top" };
      const race = async (x: unknown, y: unknown) => {
        const replies = await Promise.all([send(left, x), send(right, y)]);
        expect(replies.map((r) => r.status)).toEqual([200, 200]);
        return Promise.all(replies.map((r) => r.json()));
      };
      expect((await send(left, { ...tags, value: "false" })).status).toBe(400);
      expect((await send(right, { ...order, stamp: 1 })).status).toBe(400);
      await race(tags, order);
      expect(await read()).toMatchObject({ tagsEnabled: { value: false }, threadOrder: { value: "top" } });
      const seed = { ...tags, member: "foldersOpen", mode: "seed" };
      const [one, two] = await race(seed, { ...seed, value: true });
      expect(one).toEqual(two);
      await race({ ...seed, member: "tagsOpen" }, { ...tags, member: "tagsOpen", value: true });
      expect((await read()).tagsOpen.value).toBe(true);
      const mb = await seedMailbox(a.db, {
        accountId: first.accountId,
        folders: [{ folder: "Work" }, { folder: "Family" }],
      });
      const purged = await seedMailbox(a.db, { accountId: first.accountId });
      await a.db.delete(mailboxes).where(eq(mailboxes.id, purged));
      const foreign = await seedMailbox(a.db, { accountId: other.accountId });
      const visibility = { ...tags, member: "calendarMailboxesOff" };
      for (const missing of [purged, foreign]) {
        expect((await send(left, { ...visibility, value: [mb, missing] })).status).toBe(400);
      }
      const imported = await send(left, { ...visibility, mode: "seed", value: [purged, mb, foreign] });
      expect(imported.status).toBe(200);
      expect((await read()).calendarMailboxesOff.value).toEqual([mb]);
      const folders = await a.db.select().from(mailboxFolders).where(eq(mailboxFolders.mailboxId, mb));
      const pin = { ...tags, member: "folderPins", action: "pin", value: folders[0]!.id };
      await race(pin, { ...pin, value: folders[1]!.id });
      expect(new Set((await read()).folderPins.value)).toEqual(new Set(folders.map((f) => f.id)));
      expect((await send(left, pin, other.token)).status).toBe(400);
      const id = randomUUID();
      const original = await (await send(left, tags, first.token, id)).json();
      const reset = await (
        await send(right, { member: "tagsEnabled", action: "reset", mode: "edit" })
      ).json();
      expect(reset.stamp).toBeGreaterThan(original.stamp);
      expect(await (await send(left, tags, first.token, id)).json()).toEqual(original);
      expect((await read()).tagsEnabled.value).toBeNull();
      expect((await send(left, { ...tags, ifUnchanged: original.stamp })).status).toBe(409);
      expect((await read()).tagsEnabled.value).toBeNull();
      expect((await send(left, { ...tags, value: "x".repeat(66000) })).status).toBe(413);
      const exported = await app.handle(req("GET", "/account/export", { bearer: first.token }), {
        ...left.deps,
        session: null,
      });
      expect(exported.status).toBe(200);
      expect((await exported.json()).settings.uiPreferences).toMatchObject({
        tagsEnabled: null,
        threadOrder: "top",
      });
      await a.db
        .update(accountSettings)
        .set({ uiPreferences: { version: 1, entries: { future: "x".repeat(65500) } } })
        .where(eq(accountSettings.accountId, first.accountId));
      expect((await send(left, tags)).status).toBe(413);
      expect(await read()).toEqual({});
      await a.db.update(sessions).set({ scope: "calendar" }).where(eq(sessions.id, calendar.sessionId));
      expect((await send(right, tags, calendar.token)).status).toBe(403);
      await deleteAccount(
        {
          db: dbFor(a.db, first.accountId),
          accountId: first.accountId,
          userId: first.userId,
          now: left.deps.now,
          requestId: "erase",
        },
        { throttleKeys: throttleKeysFor(left.deps.keyProvider) },
      );
      expect(
        await a.db.select().from(accountSettings).where(eq(accountSettings.accountId, first.accountId)),
      ).toEqual([]);
      expect((await send(right, tags, first.token, id)).ok).toBe(false);
    } finally {
      await Promise.all([a.close(), b.close()]);
    }
  },
  90000,
);
