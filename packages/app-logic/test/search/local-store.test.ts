/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  HttpAdapter,
  MemoryMirrorStore,
  OhmailEngine,
  STORE_ANSWER_TIMEOUT_MS,
  STORE_SEARCH_FOLLOWUP_HOLD_MS,
} from "@ohmail/client-engine";
import { ARCHIVE_DEBOUNCE_MS } from "../../src/search/constants.js";
import { useStorePass } from "../../src/search/store-pass.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function search(local = true, first: "answer" | "fail" | "hang" | "empty" = "answer") {
  vi.useFakeTimers({ now: 0 });
  const calls: [string, string, number][] = [];
  const store = new MemoryMirrorStore();
  await store.load();
  const engine = new OhmailEngine({
    adapter: new HttpAdapter({ baseUrl: "https://mail.example" }),
    store,
    serverSearch: async (q, opts, init) => {
      const n = calls.push([q, opts.parts!, Date.now()]);
      if (opts.parts === "page") {
        // The desktop bridge can abandon the caller while the database keeps working.
        await new Promise<void>((resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("abandoned")));
          // The page read on from an empty one comes back sooner than the one beside it.
          const ms = first === "empty" && n === 3 ? 30 : 90;
          if (n !== 1 || first !== "hang") setTimeout(resolve, ms);
        });
        if (n === 1 && first === "fail") throw new Error("failed");
      }
      // An empty page with a cursor: the walk reads on from it by itself.
      if (n === 1 && first === "empty") return { items: [], total: 0, ms: n, nextCursor: "on" };
      return { items: [], total: 0, ms: n };
    },
  });
  const open = (text = "s") =>
    renderHook((words: string) => useStorePass(engine, words, "relevance", undefined, null, false, local), {
      initialProps: text,
    });
  const view = open();
  const type = async (text: string) => {
    view.rerender(text);
    await tick(0);
  };
  return { ...view, calls, type, open };
}

it("asks on the first searchable key and holds the count and facets", async () => {
  const { type, calls, result } = await search();
  expect(calls).toEqual([]);
  await type("st");
  expect(calls).toEqual([["st", "page", 0]]);
  await tick(90);
  expect(result.current.ready?.ms).toBe(1);
  await tick(STORE_SEARCH_FOLLOWUP_HOLD_MS - 91);
  expect(calls).toHaveLength(1);
  await tick(1);
  expect(calls[1]).toEqual(["st", "estimate", STORE_SEARCH_FOLLOWUP_HOLD_MS]);
});

it("asks only the latest of five edits when the previous page finishes", async () => {
  const { type, calls, result } = await search();
  for (const word of ["st", "stu", "stud", "studi", "studio"]) {
    await type(word);
    await tick(40);
  }
  expect(calls).toEqual([
    ["st", "page", 0],
    ["stud", "page", 90],
    ["studio", "page", 180],
  ]);
  await tick(69);
  expect(result.current.ready).toBeNull();
  await tick(1);
  expect(result.current.ready?.ms).toBe(3);
});

it("asks afresh after editing back to the first word", async () => {
  const { type, calls, result } = await search();
  await type("note");
  await type("notes");
  await type("note");
  await tick(90);
  expect(result.current.ready).toBeNull();
  expect(calls).toEqual([
    ["note", "page", 0],
    ["note", "page", 90],
  ]);
  await tick(90);
  expect(result.current.ready?.ms).toBe(2);
});

it("Enter settles the waiting word and releases its count with its page", async () => {
  const { type, calls, result } = await search();
  await type("no");
  await type("note");
  act(() => result.current.retry());
  await tick(180);
  expect(calls).toEqual([
    ["no", "page", 0],
    ["note", "page", 90],
    ["note", "estimate", 180],
  ]);
});

it.each([
  ["fail", 90],
  ["hang", STORE_ANSWER_TIMEOUT_MS],
] as const)("releases the next page when the first read ends in %s", async (first, bound) => {
  const { type, calls, result } = await search(true, first);
  await type("no");
  await tick(40);
  await type("note");
  await tick(bound - 41);
  expect(calls).toHaveLength(1);
  await tick(1);
  expect(calls[1]).toEqual(["note", "page", bound]);
  await tick(90);
  expect(result.current.ready?.ms).toBe(2);
});

it("drops the waiting word when Search closes", async () => {
  const { type, calls, unmount } = await search();
  await type("no");
  await type("note");
  unmount();
  await tick(STORE_ANSWER_TIMEOUT_MS);
  expect(calls).toEqual([["no", "page", 0]]);
});

it("still debounces a remote store from the last key", async () => {
  const { type, calls } = await search(false);
  await type("no");
  await tick(40);
  await type("note");
  await tick(ARCHIVE_DEBOUNCE_MS - 1);
  expect(calls).toEqual([]);
  await tick(1);
  expect(calls).toEqual([["note", "page", 40 + ARCHIVE_DEBOUNCE_MS]]);
});

it("a Search opened again waits for the page the closed one still reads", async () => {
  const { type, calls, unmount, open } = await search();
  await type("no");
  unmount();
  await tick(40);
  const again = open("note");
  await tick(49);
  expect(calls).toHaveLength(1);
  await tick(1);
  expect(calls[1]).toEqual(["note", "page", 90]);
  await tick(90);
  expect(again.result.current.ready?.ms).toBe(2);
});

it("two open searches each get their answer, one after the other", async () => {
  const { type, calls, open, result } = await search();
  await type("no");
  const other = open("pear");
  const third = open("plum");
  await tick(270);
  expect(calls.filter(([, part]) => part === "page")).toEqual([
    ["no", "page", 0],
    ["pear", "page", 90],
    ["plum", "page", 180],
  ]);
  expect(result.current.ready?.ms).toBe(1);
  expect(other.result.current.ready).not.toBeNull();
  expect(third.result.current.ready).not.toBeNull();
});

it("says nobody answered one limit after the press, also for a question that waited", async () => {
  const { type, result } = await search(true, "hang");
  await type("no");
  await tick(40);
  await type("note");
  await tick(STORE_ANSWER_TIMEOUT_MS - 1);
  expect(result.current.passState).toBe("searching");
  await tick(1);
  expect(result.current.passState).not.toBe("searching");
  await tick(90);
  expect(result.current.ready?.ms).toBe(2);
});

it("a page read on from an empty one never gives away another search's turn", async () => {
  const { type, calls, open } = await search(true, "empty");
  await type("no");
  open("pear");
  open("plum");
  await tick(90);
  const pages = () => calls.filter(([, part]) => part === "page");
  expect(pages().map(([q, , at]) => [q, at])).toEqual([
    ["no", 0],
    ["pear", 90],
    ["no", 90],
  ]);
  await tick(89);
  expect(pages()).toHaveLength(3);
  await tick(1);
  expect(pages()[3]).toEqual(["plum", "page", 180]);
});
