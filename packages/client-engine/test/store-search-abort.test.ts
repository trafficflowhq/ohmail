/**
 * A QUESTION THE PERSON REPLACED IS ABANDONED: every request of a search question (its pages, the estimate, the
 * summary) carries one leave, aborted when the walker's next question starts, when the visit ends and when the
 * search is cleared, so the store stops a search nobody waits for. The HTTP adapter aborts its fetch on it. On 21 Dec
 * a typed file name left a search per settled question running on the Cloud, and they took its connections.
 */
import { describe, expect, it } from "vitest";
import { EMPTY_PAGES_FOLLOWED, HttpAdapter, STORE_CUT_SHORT, StoreSearchWalker, type ServerSearchOpts, type ServerSearchWire } from "../src/index.js";
import { FakeStore, settle } from "./helpers/fake-store.js";

const CUT_ROWS = 74_000;

describe("a replaced search question is abandoned", () => {
  it("one leave for every request of a question, aborted when the next question starts", async () => {
    const fake = new FakeStore(CUT_ROWS, { mirror: 20 });
    const walker = new StoreSearchWalker(await fake.engine());
    walker.start({ query: "invoice" }, () => [], 0);
    await settle();
    expect(fake.searched).toEqual(["page", "estimate", "summary"]);
    const first = fake.searchedSignals;
    expect(first.every((s) => s instanceof AbortSignal && s === first[0])).toBe(true);
    expect(first[0]!.aborted).toBe(false);
    walker.start({ query: "note" }, () => [], 0);
    expect(first[0]!.aborted, "the replaced question's requests are abandoned").toBe(true);
    await settle();
    const next = fake.searchedSignals[3];
    expect(next).toBeInstanceOf(AbortSignal);
    expect(next!.aborted).toBe(false);
  });

  it("a request still on the wire is abandoned at once, and its late answer is not read", async () => {
    const fake = new FakeStore(CUT_ROWS, { mirror: 20 });
    const walker = new StoreSearchWalker(await fake.engine());
    const release = fake.holdSearch("page");
    walker.start({ query: "invoice" }, () => [], 0);
    await settle();
    const asked = fake.searchedSignals[0]!;
    walker.start({ query: "note" }, () => [], 0);
    expect(asked.aborted).toBe(true);
    release();
    await settle();
    expect(walker.state()).not.toBe("failed");
  });

  it("the visit's end and a cleared search abandon what is still asked", async () => {
    const fake = new FakeStore(CUT_ROWS, { mirror: 20 });
    const walker = new StoreSearchWalker(await fake.engine());
    walker.start({ query: "invoice" }, () => [], 0);
    await settle();
    walker.stop();
    expect(fake.searchedSignals[0]!.aborted).toBe(true);
    walker.start({ query: "note" }, () => [], 0);
    await settle();
    const later = fake.searchedSignals[fake.searchedSignals.length - 1]!;
    walker.clear();
    expect(later.aborted).toBe(true);
  });

  it("CONTROL: the question asked stays the question: no leave inside what the store is asked", async () => {
    const fake = new FakeStore(CUT_ROWS, { mirror: 20 });
    const walker = new StoreSearchWalker(await fake.engine());
    walker.start({ query: "invoice" }, () => [], 0);
    await settle();
    for (const o of fake.searchedWith) expect(Object.hasOwn(o, "signal")).toBe(false);
  });
});

describe("a page the store cut short", () => {
  /** A store whose every page ran out of its time: no row, the cursor that asks it again. */
  const cutStore = (asked: ServerSearchOpts[]) => async (_q: string, o: ServerSearchOpts): Promise<ServerSearchWire> => {
    asked.push(o);
    return o.parts === "page"
      ? { items: [], total: 0, totalExact: false, tier: "exact", nextCursor: "again", partial: "time" }
      : { items: [], total: 0, totalExact: false, tier: "exact", partial: "time" };
  };

  it("is asked again, never read as nothing found, and the walk says the store cut it short", async () => {
    const asked: ServerSearchOpts[] = [];
    const fake = new FakeStore(CUT_ROWS, { mirror: 20, engine: { serverSearch: cutStore(asked) } });
    const walker = new StoreSearchWalker(await fake.engine());
    walker.start({ query: "inv-209900123.pdf" }, () => [], 0);
    await settle(40);
    expect(asked.filter((o) => o.parts === "page").length).toBe(EMPTY_PAGES_FOLLOWED);
    expect(asked.slice(1).every((o) => o.cursor === "again")).toBe(true);
    expect(walker.state()).toBe("unfinished");
    expect(walker.failureCause()).toBe(STORE_CUT_SHORT);
    // No count is asked for a question with no answer yet.
    expect(asked.some((o) => o.parts === "estimate" || o.parts === "summary")).toBe(false);
  });

  it("CONTROL: an empty walk the store did not cut is not finished for no named cause", async () => {
    const asked: ServerSearchOpts[] = [];
    const store = async (_q: string, o: ServerSearchOpts): Promise<ServerSearchWire> => {
      asked.push(o);
      return { items: [], total: 0, totalExact: false, tier: "exact", nextCursor: "next" };
    };
    const fake = new FakeStore(CUT_ROWS, { mirror: 20, engine: { serverSearch: store } });
    const walker = new StoreSearchWalker(await fake.engine());
    walker.start({ query: "kestrel" }, () => [], 0);
    await settle(40);
    expect(walker.state()).toBe("unfinished");
    expect(walker.failureCause()).toBeNull();
  });
});

describe("the HTTP adapter abandons its fetch", () => {
  it("hands the leave to the fetch", async () => {
    let seen: AbortSignal | undefined;
    const fetch = async (_url: string, init?: RequestInit): Promise<Response> => {
      seen = init?.signal ?? undefined;
      return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const leave = new AbortController();
    await new HttpAdapter({ baseUrl: "http://local", fetch }).searchServer("invoice", { parts: "page" }, { signal: leave.signal });
    expect(seen).toBe(leave.signal);
  });

  it("reads a cut-short answer as the store said it", async () => {
    const fetch = async (): Promise<Response> => new Response(JSON.stringify({ items: [], total: 0, totalExact: false, partial: "time", nextCursor: "abc" }),
      { status: 200, headers: { "content-type": "application/json" } });
    const wire = await new HttpAdapter({ baseUrl: "http://local", fetch }).searchServer("invoice", { parts: "page" });
    expect(wire.partial).toBe("time");
    expect(wire.nextCursor).toBe("abc");
  });
});
