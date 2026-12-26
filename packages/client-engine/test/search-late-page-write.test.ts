/**
 * AN ABANDONED SEARCH MUST NOT REPLACE A NEW VISIT'S RESULTS: a page request whose leave was
 * aborted (the question was replaced, the cache reset) still gets its answer on the wire, but the
 * finished page is no longer kept — a transport that ignores cancellation cannot let the old rows
 * overwrite what the second visit just cached.
 */
import { describe, expect, it, vi } from "vitest";
import type { ServerSearchWire } from "../src/index.js";
import { storeSearchList } from "../src/index.js";
import { FakeStore, storeMessage } from "./helpers/fake-store.js";

describe("an abandoned search never overwrites a new visit's cached page", () => {
  it("the late answer of the aborted first request leaves the second visit's page in place", async () => {
    let release!: (wire: ServerSearchWire) => void;
    const first = new Promise<ServerSearchWire>((resolve) => {
      release = resolve;
    });
    const old = storeMessage(20);
    const fresh = storeMessage(40);
    const serverSearch = vi.fn((..._args: unknown[]): Promise<ServerSearchWire> => first)
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce({ items: [fresh], total: 1 });
    const fake = new FakeStore(3, { mirror: 1, engine: { serverSearch } });
    const engine = await fake.engine();
    const key = { query: "invoice" };
    const firstLeave = new AbortController();

    // ONE: the first visit is asked, its request abandoned mid-flight, the cache reset, and a
    // second visit with a live signal reads the same question.
    const late = engine.pageSearch(key, { lane: { id: "test", generation: 1 }, signal: firstLeave.signal });
    await Promise.resolve();
    firstLeave.abort();
    engine.resetStorePages(storeSearchList(key));
    const second = await engine.pageSearch(key, { lane: { id: "test", generation: 2 }, signal: new AbortController().signal });
    expect(second.state).toBe("ready");
    expect(engine.peekSearchPage(key, null)).toEqual([fresh]);

    // TWO: the abandoned request finishes on the wire — its caller still gets the answer, but the
    // cache keeps the second visit's page, and no third request was made.
    release({ items: [old], total: 1 });
    const lateOut = await late;
    expect(lateOut.state).toBe("ready");
    if (lateOut.state === "ready") expect(lateOut.items).toEqual([old]);
    expect(engine.peekSearchPage(key, null)).toEqual([fresh]);
    expect(serverSearch).toHaveBeenCalledTimes(2);
  });
});