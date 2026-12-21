import { describe, expect, it } from "vitest";
import { createSearchGate, SearchBusyError, type SearchAsk, type SearchTicket } from "../src/search-gate.js";
import { ServiceError } from "../src/errors.js";

/**
 * THE SEARCH GATE ALONE (no store): a few searches run per pool, the rest wait in arrival order and are then told the
 * store is busy; an account's new question replaces its older searches; a client that left leaves the queue; a slot
 * is held until the work settles.
 */

const ask = (accountId: string, question: string, o: Partial<SearchAsk> = {}): SearchAsk =>
  ({ accountId, question, replaces: true, ...o });

/** Settles `p` into a value the test can read without awaiting it forever. */
function watch<T>(p: Promise<T>): { readonly state: () => "pending" | "ok" | "err"; readonly value: () => T; readonly err: () => unknown } {
  let state: "pending" | "ok" | "err" = "pending";
  let value: T | undefined;
  let err: unknown;
  p.then((v) => { state = "ok"; value = v; }, (e: unknown) => { state = "err"; err = e; });
  return { state: () => state, value: () => value as T, err: () => err };
}

const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("the search gate", () => {
  it("runs at most its share at once; the next waits in arrival order and runs when a slot frees", async () => {
    const gate = createSearchGate({ running: 2, waitMs: 5_000 });
    const a = await gate.enter(ask("a", "q1"));
    const b = await gate.enter(ask("b", "q1"));
    const c = watch(gate.enter(ask("c", "q1")));
    const d = watch(gate.enter(ask("d", "q1")));
    await tick();
    expect([c.state(), d.state()]).toEqual(["pending", "pending"]);
    expect(gate.census()).toEqual({ running: 2, queued: 2 });
    a.done();
    await tick();
    expect([c.state(), d.state()]).toEqual(["ok", "pending"]);
    a.done();
    await tick();
    expect(d.state(), "a release twice frees one slot").toBe("pending");
    b.done();
    await tick();
    expect(d.state()).toBe("ok");
    c.value().done();
    d.value().done();
    expect(gate.census()).toEqual({ running: 0, queued: 0 });
  });

  it("a search that waited past the wait is told the store is busy, and leaves the queue", async () => {
    const gate = createSearchGate({ running: 1, waitMs: 30 });
    const held = await gate.enter(ask("a", "q1"));
    const late = watch(gate.enter(ask("b", "q1")));
    await tick(60);
    expect(late.state()).toBe("err");
    expect(late.err()).toBeInstanceOf(SearchBusyError);
    expect(gate.census()).toEqual({ running: 1, queued: 0 });
    held.done();
  });

  it("an account's new question replaces its older searches: a queued one at once, a running one at its check point", async () => {
    const gate = createSearchGate({ running: 1, waitMs: 5_000 });
    const running = await gate.enter(ask("me", "re-2"));
    const queued = watch(gate.enter(ask("me", "re-20")));
    const stopped = watch(running.stopped);
    await tick();
    expect(queued.state()).toBe("pending");
    const newest = watch(gate.enter(ask("me", "re-202")));
    await tick();
    expect(queued.state()).toBe("err");
    expect((queued.err() as ServiceError).code).toBe("search_superseded");
    expect(stopped.state(), "the running one's caller is answered at once").toBe("err");
    expect(() => running.supersede.check()).toThrow(ServiceError);
    await expect(running.supersede.turn()).rejects.toThrow(ServiceError);
    // Its statement still holds the slot until it settles: the newest waits for it.
    expect(newest.state()).toBe("pending");
    running.done();
    await tick();
    expect(newest.state()).toBe("ok");
    expect(() => newest.value().supersede.check()).not.toThrow();
    newest.value().done();
  });

  it("CONTROL: another account, a cursor page, a count and the same question asked again replace nothing", async () => {
    const gate = createSearchGate({ running: 5, waitMs: 5_000 });
    const mine = await gate.enter(ask("me", "invoice"));
    await gate.enter(ask("other", "kestrel")).then((t) => t.done());
    const followUp = watch(gate.enter(ask("me", "invoice", { replaces: false })));
    const again = watch(gate.enter(ask("me", "invoice")));
    await tick();
    expect(() => mine.supersede.check()).not.toThrow();
    mine.done();
    await tick();
    expect(followUp.state()).toBe("ok");
    followUp.value().done();
    await tick();
    expect(again.state()).toBe("ok");
    again.value().done();
    expect(gate.census()).toEqual({ running: 0, queued: 0 });
  });

  it("a new question replaces only its own asker's: another tab's lane or another device's session keeps its search", async () => {
    const gate = createSearchGate({ running: 5, waitMs: 5_000 });
    const phone = await gate.enter(ask("me", "invoice", { scope: "session-phone" }));
    const desktop = watch(gate.enter(ask("me", "kestrel", { scope: "session-desktop" })));
    await tick();
    expect(() => phone.supersede.check(), "another device's question replaces nothing").not.toThrow();
    const phoneNext = watch(gate.enter(ask("me", "invoices", { scope: "session-phone" })));
    await tick();
    expect(() => phone.supersede.check(), "the same asker's next question replaces it").toThrow(ServiceError);
    phone.done();
    await tick();
    expect(desktop.state()).toBe("ok");
    desktop.value().done();
    await tick();
    expect(phoneNext.state()).toBe("ok");
    phoneNext.value().done();
    expect(gate.census()).toEqual({ running: 0, queued: 0 });
  });

  it("one running search per account: its next waits, and another account's search goes ahead of it", async () => {
    const gate = createSearchGate({ running: 2, waitMs: 5_000 });
    const first = await gate.enter(ask("me", "page", { replaces: false }));
    const count = watch(gate.enter(ask("me", "count", { replaces: false })));
    const neighbour = watch(gate.enter(ask("you", "q")));
    await tick();
    expect([count.state(), neighbour.state()]).toEqual(["pending", "ok"]);
    first.done();
    await tick();
    expect(count.state()).toBe("ok");
    count.value().done();
    neighbour.value().done();
    expect(gate.census()).toEqual({ running: 0, queued: 0 });
  });

  it("a client that left leaves the queue at once, or stops at its next check point; an aborted one is never admitted", async () => {
    const gate = createSearchGate({ running: 1, waitMs: 5_000 });
    const leftRunning = new AbortController();
    const running = await gate.enter(ask("a", "q", { signal: leftRunning.signal }));
    const leftQueued = new AbortController();
    const queued = watch(gate.enter(ask("b", "q", { signal: leftQueued.signal })));
    await tick();
    leftQueued.abort();
    await tick();
    expect(queued.state()).toBe("err");
    expect(gate.census().queued).toBe(0);
    leftRunning.abort();
    expect(() => running.supersede.check()).toThrow(ServiceError);
    running.done();
    const gone = new AbortController();
    gone.abort();
    await expect(gate.enter(ask("c", "q", { signal: gone.signal }))).rejects.toThrow(ServiceError);
    expect(gate.census()).toEqual({ running: 0, queued: 0 });
  });

  it("a ticket's slot is the work's: released once, by the work, whatever its caller was told", async () => {
    const gate = createSearchGate({ running: 1, waitMs: 5_000 });
    const t: SearchTicket = await gate.enter(ask("a", "q1"));
    const newer = watch(gate.enter(ask("a", "q2")));
    await tick();
    expect(() => t.supersede.check(), "replaced").toThrow(ServiceError);
    // Replaced, but not settled: its newer question still waits for the slot.
    expect(newer.state()).toBe("pending");
    t.done();
    await tick();
    expect(newer.state()).toBe("ok");
    newer.value().done();
    expect(gate.census()).toEqual({ running: 0, queued: 0 });
  });
});
