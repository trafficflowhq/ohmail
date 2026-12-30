import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { apiRoutes, createApp } from "@trafficflow/api";
import { createLogger } from "@trafficflow/core";
import { ImapAdapter } from "@trafficflow/core/adapters/imap";
import { folderState, mailboxCredentials, mailboxes, messages } from "@trafficflow/db";
import { makeOwnedDb, makeChangeWakeHub } from "@trafficflow/db/cloud";
import { throwawayDb } from "@trafficflow/db/testing";
import { changeWait } from "@ohmail/app-logic/session/change-wait";
import type { WakeStreamLike } from "@ohmail/app-logic/session/sync-scheduler";
import { HttpAdapter } from "@ohmail/client-engine";
import { makeDeps, perRequest, req, seedSession } from "../../../packages/api/test/helpers.js";
import { emlOf, imapCfg, rawClient, uidInFolder } from "../../../packages/organizer/test/_workerenv.js";
import { startWorker } from "../src/index.js";

const app = createApp(apiRoutes);
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("new mail during slower folder work", () => {
  it("checks a non-IDLE mailbox in backoff alongside live mailboxes on one manual pull", async () => {
    const fixture = throwawayDb("manual_pull");
    await fixture.createFromTemplate();
    const owned = makeOwnedDb(fixture.url);
    const { db } = owned;
    const now = new Date();
    const { deps } = await makeDeps(now, {}, { db });
    const session = await seedSession(db, { now });
    const { accountId } = session;
    const boxes = Array.from({ length: 8 }, () => imapCfg());
    let worker: Awaited<ReturnType<typeof startWorker>> | undefined;
    try {
      vi.mocked(ImapAdapter.prototype.connect).mockRestore();
      vi.mocked(ImapAdapter.prototype.close).mockRestore();
      for (const [index, cfg] of boxes.entries()) {
        const [row] = await db.insert(mailboxes).values({
          accountId, provider: "imap", address: cfg.auth.user, organizerRole: "reader",
          ...(index < 5 ? {} : {
            status: "error", errorCode: "connect", retryCount: 2, failedAt: now,
            retryAfter: new Date(now.getTime() + 600_000),
          }),
        }).returning({ id: mailboxes.id });
        const enc = await deps.keyProvider.encrypt(cfg.auth.pass);
        await db.insert(mailboxCredentials).values({
          accountId, mailboxId: row!.id, transport: "imap", secretEnc: enc.ciphertext, keyVersion: enc.keyVersion,
          meta: { host: cfg.host, port: cfg.port, secure: false, user: cfg.auth.user },
        });
      }
      const connected = new Set<string>();
      let repeatedChecks = 0;
      worker = await startWorker({
        databaseUrl: fixture.url, keyProvider: deps.keyProvider, sentDomain: boxes[0]!.sentDomain,
        pollIntervalMs: 60_000, rosterIntervalMs: 60_000, imapIdle: false,
        adapterFactory: (config, ctx) => {
          const cfg = boxes.find((b) => b.auth.user === config.auth.user)!;
          connected.add(cfg.auth.user);
          const adapter = new ImapAdapter(cfg, { onConnectionError: ctx.onConnectionError });
          const changes = adapter.changesSince.bind(adapter);
          adapter.changesSince = async (...args) => {
            if (args[1]?.inboxOnly && boxes.indexOf(cfg) >= 5) repeatedChecks++;
            return changes(...args);
          };
          return adapter;
        },
      });
      const checks = async () => {
        const result = await app.handle(req("GET", "/mailboxes", { bearer: session.token }), perRequest({ ...deps, db }));
        expect(result.status).toBe(200);
        return (await result.json()).items as Array<{
          id: string; status: string; lastSyncAt: string | null; inboxCheckedAt?: string;
        }>;
      };
      await expect.poll(async () => (await checks()).filter((m) => m.lastSyncAt).length, { timeout: 30_000 }).toBe(5);
      expect(connected.size).toBe(5);
      const start = performance.now();
      const response = await app.handle(req("POST", "/sync/pull", { bearer: session.token }), perRequest({ ...deps, db }));
      expect(response.status).toBe(202);
      const requested = new Map<string, number>();
      for (const row of (await response.json()).mailboxes) requested.set(row.id, Date.parse(row.requestedAt));
      await expect.poll(async () => (await checks()).filter((m) => m.status === "connected" &&
        [m.lastSyncAt, m.inboxCheckedAt].some((stamp) => stamp && Date.parse(stamp) >= requested.get(m.id)!)).length,
      { timeout: 15_000, interval: 100 }).toBe(boxes.length);
      console.info("pull ms", Math.round(performance.now() - start), "checked", requested.size);
      expect(connected.size).toBe(boxes.length);
      // A new connection already checks the inbox on its first visit.
      await expect.poll(async () => (await db.select({ at: mailboxes.syncRequestedAt }).from(mailboxes))
        .every((row) => row.at === null), { timeout: 6000 }).toBe(true);
      await wait(500);
      expect(repeatedChecks).toBe(0);
    } finally {
      await worker?.stop();
      await owned.close();
      await fixture.drop();
    }
  }, 60_000);

  it("after a restart looks at every INBOX, then does a first import, then the walks owed again", async () => {
    const fixture = throwawayDb("first_look");
    await fixture.createFromTemplate();
    const owned = makeOwnedDb(fixture.url);
    const { db } = owned;
    const now = new Date();
    const { deps } = await makeDeps(now, {}, { db });
    const { accountId } = await seedSession(db, { now });
    const boxes = Array.from({ length: 4 }, () => imapCfg());
    const target = boxes.at(-1)!;
    // Added while nothing ran: it owes its first import when the others only owe a walk again.
    const newcomer = imapCfg();
    const all = [...boxes, newcomer];
    let worker: Awaited<ReturnType<typeof startWorker>> | undefined;
    let server: Awaited<ReturnType<typeof rawClient>> | undefined;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const looked = new Set<string>();
    const walks: string[] = [];
    let attached = 0;
    let restarted = false;
    const start = () => startWorker({
      databaseUrl: fixture.url, keyProvider: deps.keyProvider, sentDomain: target.sentDomain,
      // One lane: the order of the turns is what is asked.
      pollIntervalMs: 60_000, rosterIntervalMs: 60_000, imapIdle: false, cycleLanes: 1,
      adapterFactory: (config, ctx) => {
        const cfg = all.find((b) => b.auth.user === config.auth.user)!;
        const adapter = new ImapAdapter(cfg, { onConnectionError: ctx.onConnectionError });
        const changes = adapter.changesSince.bind(adapter);
        adapter.changesSince = async (...args) => {
          if (restarted) {
            // Every mailbox is connected before the first turn takes one of them.
            await expect.poll(() => attached, { timeout: 20_000 }).toBe(all.length);
            if (args[1]?.inboxOnly) looked.add(cfg.auth.user);
            else {
              walks.push(cfg.auth.user);
              await blocked;
            }
          }
          return changes(...args);
        };
        const connect = adapter.connect.bind(adapter);
        adapter.connect = async () => { await connect(); attached++; };
        return adapter;
      },
    });
    const imported = async () => (await db.select({ at: mailboxes.initialImportCompletedAt }).from(mailboxes))
      .filter((row) => row.at !== null).length;
    try {
      vi.mocked(ImapAdapter.prototype.connect).mockRestore();
      vi.mocked(ImapAdapter.prototype.close).mockRestore();
      const add = async (cfg: (typeof all)[number]): Promise<void> => {
        const [row] = await db.insert(mailboxes).values({
          accountId, provider: "imap", address: cfg.auth.user, organizerRole: "organizer",
          organizeConsentedAt: new Date(now.getTime() - 60_000),
        }).returning({ id: mailboxes.id });
        const enc = await deps.keyProvider.encrypt(cfg.auth.pass);
        await db.insert(mailboxCredentials).values({
          accountId, mailboxId: row!.id, transport: "imap", secretEnc: enc.ciphertext, keyVersion: enc.keyVersion,
          meta: { host: cfg.host, port: cfg.port, secure: false, user: cfg.auth.user },
        });
      };
      for (const cfg of boxes) await add(cfg);
      worker = await start();
      await expect.poll(imported, { timeout: 40_000 }).toBe(boxes.length);
      await worker.stop();
      worker = undefined;

      server = await rawClient(target);
      const id = randomUUID() + "@" + target.sentDomain;
      await server.append("INBOX", emlOf({ from: target.auth.user, subject: "While away", messageId: id }));
      await add(newcomer);
      attached = 0;
      restarted = true;
      worker = await start();
      const arrived = async () => (await db.select({ id: messages.id }).from(messages)
        .where(eq(messages.accountId, accountId))).length;
      await expect.poll(arrived, { timeout: 25_000 }).toBe(1);
      await expect.poll(() => walks, { timeout: 10_000 }).toEqual([newcomer.auth.user]);
      expect([...looked].sort()).toEqual(boxes.map((b) => b.auth.user).sort());
      release();
      // The look replaces no walk: each mailbox still gets its own.
      await expect.poll(() => new Set(walks).size, { timeout: 20_000 }).toBe(all.length);
      expect(await arrived()).toBe(1);
    } finally {
      release();
      await server?.logout();
      await worker?.stop();
      await owned.close();
      await fixture.drop();
    }
  }, 120_000);

  it.each(["idle", "provider", "press", "move", "other folder", "open client"] as const)("serves %s within five seconds", async (mode) => {
    const besideLongTurn = mode === "move" || mode === "other folder";
    const fixture = throwawayDb("inbox_arrivals");
    await fixture.createFromTemplate();
    const owned = makeOwnedDb(fixture.url);
    const db = owned.db;
    const now = new Date();
    const { deps } = await makeDeps(now, {}, { db });
    const session = await seedSession(db, { now });
    const { accountId } = session;
    const boxes = Array.from({ length: besideLongTurn ? 2 : mode === "press" ? 8 : 1 }, () => imapCfg());
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    let testing = false;
    let held = false;
    let rearmed = false;
    let firstWalkAt: number | undefined;
    let admitted: number | undefined;
    const logger = createLogger({
      service: "worker", level: "info",
      sink: (line) => {
        if (testing && JSON.parse(line).event === "wake_admitted") admitted ??= performance.now();
      },
    });
    let holdTimer: ReturnType<typeof setTimeout> | undefined;
    const target = boxes.at(-1)!;
    const id = randomUUID() + "@" + target.sentDomain;
    const letter = emlOf({ from: target.auth.user, subject: "Arrival", messageId: id });
    const scans = new Set<string>();
    const walked = new Set<string>();
    const ready = new Set<string>();
    const hub = makeChangeWakeHub(fixture.url);
    let client: WakeStreamLike | undefined;
    let worker: Awaited<ReturnType<typeof startWorker>> | undefined;
    let server: Awaited<ReturnType<typeof rawClient>> | undefined;
    try {
      for (const cfg of boxes) {
        const [row] = await db.insert(mailboxes).values({
          accountId, provider: "imap", address: cfg.auth.user, organizerRole: "organizer",
          organizeConsentedAt: new Date(now.getTime() - 60_000),
        }).returning();
        const enc = await deps.keyProvider.encrypt(cfg.auth.pass);
        await db.insert(mailboxCredentials).values({
          accountId, mailboxId: row!.id, transport: "imap", secretEnc: enc.ciphertext, keyVersion: enc.keyVersion,
          meta: { host: cfg.host, port: cfg.port, secure: false, user: cfg.auth.user },
        });
      }
      // The API fixture stubs the provider. This worker needs the real GreenMail connection.
      vi.mocked(ImapAdapter.prototype.connect).mockRestore();
      vi.mocked(ImapAdapter.prototype.close).mockRestore();
      server = await rawClient(target);
      if (mode === "move") await server.append("INBOX", letter);
      worker = await startWorker({
        databaseUrl: fixture.url, keyProvider: deps.keyProvider, sentDomain: boxes[0]!.sentDomain,
        pollIntervalMs: 60_000, rosterIntervalMs: 60_000, logger, imapIdle: true,
        adapterFactory: (config, ctx) => {
          const cfg = boxes.find((b) => b.auth.user === config.auth.user)!;
          const adapter = new ImapAdapter(cfg, { onConnectionError: ctx.onConnectionError });
          const watch = adapter.watch.bind(adapter);
          if (mode !== "provider") adapter.watch = (ring, options) => watch(() => { if (mode !== "press" || !testing) ring(); }, options);
          const rearm = adapter.rearmWatch.bind(adapter);
          adapter.rearmWatch = async () => {
            await rearm();
            if (testing) rearmed = true;
            ready.add(cfg.auth.user);
          };
          // One unresponsive server, plus an unrelated folder list that cannot finish
          // until after the delivery check. Keep the actual INBOX connection and fetch.
          const changes = adapter.changesSince.bind(adapter);
          adapter.changesSince = async (...args) => {
            if (besideLongTurn && cfg === boxes[0]) {
              held = true;
              await blocked;
              held = false;
            }
            if (testing) {
              if (args[1]?.inboxOnly) scans.add(cfg.auth.user);
              if (mode === "press" && cfg === boxes[0]) await blocked;
            }
            return changes(...args);
          };
          const list = adapter["foldersToScan"].bind(adapter);
          adapter["foldersToScan"] = async () => {
            if (testing) {
              firstWalkAt ??= scans.size;
              if (!besideLongTurn) await blocked;
              walked.add(cfg.auth.user);
            }
            return list();
          };
          return adapter;
        },
      });
      if (besideLongTurn) {
        // Hold the other provider inside its real worker turn. The regular
        // minute poll cannot rescue an action stranded behind this pass.
        await expect.poll(() => held && ready.has(target.auth.user), { timeout: 30_000 }).toBe(true);
        holdTimer = setTimeout(release, 25_000);
        testing = true;
        const start = performance.now();
        if (mode === "move") {
          const [row] = await db.select({ id: messages.id }).from(messages);
          const result = await app.handle(req("POST", "/messages/" + row!.id + "/move", {
            bearer: session.token, body: JSON.stringify({ folder: "ohmail/News" }),
          }), perRequest({ ...deps, db }));
          expect(result.status).toBe(200);
        } else {
          await server.append("ohmail.News", letter);
        }
        const visible = mode === "move"
          ? async () => (await uidInFolder(server!, "ohmail.News", id)).length
          : async () => (await db.select({ id: folderState.messageId }).from(folderState)
            .where(eq(folderState.observedFolder, "ohmail/News"))).length;
        let nextArrival = 0;
        let count = 0;
        while (performance.now() - start < 30_000 && !(count = await visible())) {
          if (mode === "other folder" && performance.now() - start >= nextArrival) {
            nextArrival += 1_500;
            await server.append("INBOX", emlOf({
              from: target.auth.user, subject: "Inbox", messageId: randomUUID() + "@" + target.sentDomain,
            }));
          }
          await wait(50);
        }
        const ms = Math.round(performance.now() - start);
        console.info("arrival press", mode, "ms", ms, "held", held, "visible", count,
          "admitted after", admitted === undefined ? null : Math.round(admitted - start));
        expect(count).toBe(1);
        expect(ms).toBeLessThan(5_000);
        expect(held).toBe(true);
        expect(walked.has(target.auth.user)).toBe(true);
        return;
      }
      await expect.poll(() => ready.size, { timeout: 30_000 }).toBe(boxes.length);
      const received = new Set<string>();
      if (mode === "open client") {
        const send = async (path: string, init?: RequestInit) => {
          const request = req("GET", path, { bearer: session.token });
          new Headers(init?.headers).forEach((value, name) => request.headers.set(name, value));
          return app.handle(new Request(request, { signal: init?.signal }), perRequest({
            ...deps, db, changeWake: hub,
            sse: { enabled: false, wait: true, pollMs: 8_000, lifetimeMs: 270_000, heartbeatMs: 15_000 },
          }));
        };
        const http = new HttpAdapter({ baseUrl: "", fetch: send, getCookie: () => null });
        let cursor = (await http.sync({ since: "0" })).cursor;
        let pending = Promise.resolve();
        client = changeWait(send);
        client.addEventListener("sync", () => {
          pending = pending.then(async () => {
            const page = await http.sync({ since: cursor });
            for (const item of page.changes.creates) if (item.type === "message") received.add(item.id);
            cursor = page.cursor;
          });
        });
        await expect.poll(() => client?.readyState).toBe(1);
      }
      const fullStamps = async () => (await db.select({ id: mailboxes.id, stamp: mailboxes.lastSyncAt })
        .from(mailboxes).orderBy(mailboxes.id)).map((r) => r.stamp?.getTime());
      const before = await fullStamps();
      testing = true;
      const requested = new Map<string, number>();
      const start = performance.now();
      await server.append("INBOX", letter);
      if (mode === "press") {
        const response = await app.handle(req("POST", "/sync/pull", { bearer: session.token }), deps);
        expect(response.status).toBe(202);
        for (const { id, requestedAt } of (await response.json()).mailboxes) {
          requested.set(id, Date.parse(requestedAt));
        }
        expect(requested.size).toBe(boxes.length);
      }
      const visible = async () => (await db.select({ id: messages.id }).from(messages)
        .innerJoin(folderState, eq(messages.id, folderState.messageId))
        .where(and(eq(messages.accountId, accountId), eq(folderState.desiredFolder, "INBOX")))).length;
      let count = 0;
      while (performance.now() - start < 5_000 && !(count = await visible())) await wait(30);
      if (client) await expect.poll(() => received.size, {
        timeout: Math.max(1, 5_000 - (performance.now() - start)),
      }).toBe(1);
      const took = Math.round(performance.now() - start);
      console.info("arrival", mode, "ms", took, "visits", scans.size, "visible", count);
      expect(count).toBe(1);
      expect(took).toBeLessThan(5_000);
      expect(await fullStamps()).toEqual(before);
      if (mode === "press") {
        // The target can arrive before the last other provider starts.
        // Every distinct mailbox must get a turn within the same budget.
        const remaining = () => Math.max(1, 5_000 - (performance.now() - start));
        await expect.poll(() => scans.size, { timeout: remaining() }).toBe(boxes.length);
        const checked = async () => {
          const result = await app.handle(req("GET", "/mailboxes", { bearer: session.token }), perRequest({ ...deps, db }));
          expect(result.status).toBe(200);
          const { items } = await result.json();
          return items.filter((r: { id: string; inboxCheckedAt: string | null }) =>
            r.inboxCheckedAt && Date.parse(r.inboxCheckedAt) >= requested.get(r.id)!).length;
        };
        await expect.poll(checked, { timeout: remaining() }).toBe(boxes.length - 1);
        expect(performance.now() - start).toBeLessThan(5_000);
        expect(walked.size).toBe(0);
        expect(await fullStamps()).toEqual(before);
        release();
        await expect.poll(checked, { timeout: 5_000 }).toBe(boxes.length);
      }
      if (mode === "provider") {
        await expect.poll(() => rearmed, { timeout: 5_000 }).toBe(true);
        await wait(500);
        expect(firstWalkAt).toBeUndefined();
        // A subsequent app action must still get the full visit in this pass.
        const response = await app.handle(req("POST", "/sync/pull", { bearer: session.token }), deps);
        expect(response.status).toBe(202);
      }
      // The regular visit still owns flags and filing once the check has finished.
      release();
      await expect.poll(() => walked.size, { timeout: 20_000 }).toBe(boxes.length);
      expect(firstWalkAt).toBe(boxes.length);
      expect(await visible()).toBe(1);
    } finally {
      client?.close();
      await hub.end();
      clearTimeout(holdTimer);
      testing = false;
      release();
      await server?.logout();
      await worker?.stop();
      await owned.close();
      await fixture.drop();
    }
  }, 90_000);
});
