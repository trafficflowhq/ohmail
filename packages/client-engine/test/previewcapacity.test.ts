import type { SyncChange } from "../src/index.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpAdapter, MemoryMirrorStore, OhmailEngine } from "../src/index.js";
import { storeMessage } from "./helpers/fake-store.js";

/**
 * FOUR BACKGROUND READS STAY FOUR WHEN AN OPEN LEAVES: an urgent read may exceed the cap by one,
 * but every finish must release exactly one slot — a finish must not start the queue head while
 * the cap is still reached, or a second background read climbs in beside the promoted one.
 */

const t0 = new Date("2026-10-21T08:00:00.000Z").getTime();
const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const BODY = { text: "t", html: null, loadedRemoteContent: false };

const flush = async (turns = 30): Promise<void> => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

async function world() {
  const rows = Array.from({ length: 7 }, (_, i) => storeMessage(i));
  const index = new Map(rows.map((m, i) => [m.id, i]));
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges(rows.map((m, i) => ({
    type: "message", op: "create", id: m.id, seq: i + 1, updatedAt: m.updatedAt, entity: m,
  })) as SyncChange[]);
  const starts: Array<{ index: number; priority: string | undefined }> = [];
  const gated = new Map<number, (r: Response) => void>();
  const fetch = (url: string, init?: RequestInit): Promise<Response> => {
    const path = url.replace("http://api.test", "");
    const hit = /^\/messages\/([^/]+)\/body$/.exec(path);
    if (hit !== null) {
      const i = index.get(decodeURIComponent(hit[1]!))!;
      starts.push({ index: i, priority: init?.priority });
      return new Promise<Response>((resolve) => gated.set(i, resolve));
    }
    return Promise.resolve(json({}));
  };
  const adapter = new HttpAdapter({ baseUrl: "http://api.test", fetch });
  (adapter as unknown as Record<string, unknown>).fetchBodies = undefined;
  const engine = new OhmailEngine({ adapter, store, now: () => new Date(t0) });
  return {
    engine,
    ids: rows.map((m) => m.id),
    started: (): number[] => starts.map((s) => s.index),
    priorityOf: (i: number): string | undefined => starts.find((s) => s.index === i)?.priority,
    release: (i: number): void => { gated.get(i)!(json(BODY)); },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(t0);
});
afterEach(() => { vi.useRealTimers(); });

describe("an open's finish releases exactly one slot", () => {
  for (const promote of [false, true]) {
    it(`an urgent open ${promote ? "promoted out of the queue" : "asking directly"} keeps background reads at four`, async () => {
      const w = await world();
      const done: Promise<void>[] = [];
      for (let i = 0; i <= 4; i++) done.push(w.engine.hydrateBody(w.ids[i]!));
      await flush();
      if (promote) {
        const queued = w.engine.hydrateBody(w.ids[5]!);
        await flush();
        done.push(queued, w.engine.hydrateBody(w.ids[5]!, { urgent: true }));
      } else {
        done.push(w.engine.hydrateBody(w.ids[5]!, { urgent: true }));
      }
      done.push(w.engine.hydrateBody(w.ids[6]!));
      await flush();
      expect(w.started(), "five in the air, the urgent one fifth").toEqual([0, 1, 2, 3, 5]);
      expect(w.priorityOf(5)).toBe("high");

      w.release(5);
      await flush();
      expect(w.started(), "the urgent finish releases its slot; the cap is still reached").toEqual([0, 1, 2, 3, 5]);

      w.release(0);
      await flush();
      expect(w.started()).toEqual([0, 1, 2, 3, 5, 4]);

      w.release(1);
      await flush();
      expect(w.started()).toEqual([0, 1, 2, 3, 5, 4, 6]);

      for (const i of [2, 3, 4, 6]) w.release(i);
      await Promise.all(done);
    });
  }
});