import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, it, vi, expect } from "vitest";
import { JSDOM } from "jsdom";
import { act, renderHook } from "@testing-library/react";
import { accounts, folderState, mailboxes, messages, rules } from "@trafficflow/db";
import { runMigrations } from "@trafficflow/db/admin";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { MIGRATED_DB_SETUP_BUDGET_MS, MIGRATED_DB_TEARDOWN_BUDGET_MS, makeTestDb, realPgAvailable, TEST_DIALECT_ENV, throwawayDb } from "@trafficflow/db/testing";
import { dbFor, MessageService, RulesService, type Db } from "@trafficflow/services";
import { ruleRetroPass } from "@ohmail/organizer/rule-retro";
import { FixturesAdapter } from "@ohmail/testing/adapter";
import {
  MemoryMirrorStore,
  MutationRejectedError,
  OhmailEngine,
  type SyncChange,
} from "@ohmail/client-engine";
import { useRoutingUndo } from "@ohmail/app-logic/press/routing-undo";

const ADDR = ["shop", "example.invalid"].join("@");
const disposable = throwawayDb("sender_retry");
let owned: ReturnType<typeof makeOwnedDb> | undefined;

beforeAll(async () => {
  if (process.env[TEST_DIALECT_ENV] !== "sqlite" && (await realPgAvailable())) {
    await disposable.create(runMigrations);
    owned = makeOwnedDb(disposable.url);
  }
}, MIGRATED_DB_SETUP_BUDGET_MS);
afterAll(async () => {
  if (owned) {
    await owned.close();
    await disposable.drop();
  }
}, MIGRATED_DB_TEARDOWN_BUDGET_MS);

it.each([true, false])(
  "waits for a queued receipt before refiling four other letters when accepted is %s",
  async (accepted) => {
    const db = owned?.db ?? ((await makeTestDb()) as unknown as Db);
    const accountId = randomUUID();
    await db.insert(accounts).values({ id: accountId, name: "Receipt test" });
    const [source, live] = await db
      .insert(mailboxes)
      .values(
        ["source", "live"].map((name) => ({
          accountId,
          provider: "imap",
          address: name + "-" + ADDR,
          status: name === "source" && !accepted ? "disabled" : "connected",
          organizerRole: "organizer",
          organizeConsentedAt: new Date(),
        })),
      )
      .returning();
    const receipts = "ohmail/Receipts";
    const screened = "ohmail/Screened";
    const [stored] = await db
      .insert(rules)
      .values({
        accountId,
        kind: "sender",
        match: ADDR,
        destination: receipts,
        provenance: "manual",
        enabled: true,
      })
      .returning();
    if (!stored || !source || !live) throw new Error("missing sender fixture");
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const id = randomUUID();
      await db.insert(messages).values({
        id,
        accountId,
        mailboxId: i ? live.id : source.id,
        messageIdHeader: id,
        bodyHash: id,
        dedupKey: id,
        subject: "A receipt",
        fromAddress: ADDR,
        nativeLocator: { folder: receipts, ref: "1:" + (i + 1) },
      });
      await db.insert(folderState).values({
        messageId: id,
        accountId,
        desiredFolder: receipts,
        observedFolder: receipts,
        lastSetBy: "us",
        reconcileStatus: "reconciled",
        conflict: false,
      });
      ids.push(id);
    }
    const ctx = {
      db: dbFor(db, accountId),
      accountId,
      userId: null,
      now: () => new Date(),
      requestId: randomUUID(),
    };
    const ruleService = new RulesService();
    const msg = new MessageService();
    const selected = ids[0]!;
    const read = new MemoryMirrorStore();
    await read.load();
    const at = new Date().toISOString();
    const entity = {
      ...stored,
      createdAt: at,
      updatedAt: at,
      stats: { hits: 0, lastHitAt: null, demotions: 0 },
    };
    await read.applyChanges([
      { type: "rule", op: "create", id: stored.id, entity, seq: 1, updatedAt: at },
    ] as SyncChange[]);
    let offline = true;
    const fixture = new FixturesAdapter();
    const engine = new OhmailEngine({
      adapter: {
        sync: (params) => fixture.sync(params),
        mutate: async (mutation) => {
          if (offline) throw new MutationRejectedError("offline", { code: "network", retryable: true });
          if (mutation.kind !== "move") throw new Error("expected a move");
          try {
            await msg.move(ctx, mutation.messageId, { folder: screened, pressRule: true });
          } catch (error) {
            if (!(error instanceof Error) || error.name !== "MailboxNotFoundError") throw error;
            throw new MutationRejectedError("unavailable", {
              code: "not_found",
              status: 404,
              retryable: false,
            });
          }
          return { changes: [], seq: null };
        },
      },
    });
    await engine.start();
    const dom = new JSDOM("", { url: "https:" + "//test.invalid" });
    vi.stubGlobal("window", dom.window);
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("localStorage", dom.window.localStorage);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const writes: string[] = [];
    const after = vi.fn();
    const routing = renderHook(() =>
      useRoutingUndo({
        read: () => read,
        scope: accountId,
        windowMs: 10,
        followMove: (key) => engine.followMove(key),
        send: async (m) => {
          if (m.kind !== "rule_update") throw new Error("expected sender update");
          writes.push(m.ruleId);
          await ruleService.update(ctx, m.ruleId, { destination: m.destination, applyRetro: m.applyRetro });
          return { status: "confirmed" };
        },
        toast: vi.fn(),
        copy: { gone: "gone", notSaved: "unsaved", expired: () => "expired", correction: () => "correction" },
      }),
    );
    try {
      const id = randomUUID();
      const move = engine.mutate({ kind: "move", messageId: selected, folder: screened }, { key: id });
      expect((await move).status).toBe("queued");
      await act(async () => {
        routing.result.current.holdScreen({
          id,
          seedId: selected,
          address: ADDR,
          dest: "screened",
          messageIds: [selected],
          note: { sender: ADDR, place: "Screened out", count: 1 },
          makeRule: true,
          applyRetro: true,
          resolution: "keep",
          shown: [],
          moves: [move],
          after,
        });
        window.dispatchEvent(new window.Event("pagehide"));
      });
      expect(writes).toEqual([]);
      offline = false;
      await act(async () => {
        const [receipt] = await engine.flushPending();
        expect(receipt?.status).toBe(accepted ? "confirmed" : "rolled_back");
        await vi.waitFor(() => expect(after).toHaveBeenCalledTimes(1));
      });
      const pass = await ruleRetroPass(ctx.db, { accountId, trustedAuthservIdsFor: async () => new Set() });
      const current = (await db.select().from(rules)).find((row) => row.id === stored.id);
      const rows = (await db.select().from(folderState)).filter((row) => row.accountId === accountId);
      expect({
        folder: current?.destination,
        moved: pass.moved,
        destinations: rows.map((r) => r.desiredFolder),
      }).toEqual({
        folder: accepted ? screened : receipts,
        moved: accepted ? 4 : 0,
        destinations: Array(5).fill(accepted ? screened : receipts),
      });
      expect(writes).toEqual(accepted ? [stored.id] : []);
      expect(after.mock.calls[0]?.[0].worst).toBe(accepted ? "confirmed" : "rolled_back");
    } finally {
      routing.unmount();
      dom.window.close();
      vi.unstubAllGlobals();
    }
  },
);
