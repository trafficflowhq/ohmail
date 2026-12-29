// @vitest-environment jsdom
/**
 * ENTER ASKS AGAIN AND OPENS THE HIT THAT STANDS. The field's own handler asks the store at once; the list's Enter runs
 * after it, on the document. Between the two a browser empties its microtasks, and there the rows of a letter only the
 * store knows were already gone.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OhmailEngine, SearchHit } from "@ohmail/client-engine";
import { useSearchList } from "../../src/search/search-list.js";
import type { SearchListInput } from "../../src/search/types.js";

type Keys = { cursor: number; openAt: (i: number) => void; step: (d: -1 | 1) => void };
const world = vi.hoisted(() => ({ rows: [] as unknown[], asked: 0, keys: null as unknown }));

/* The store: asked again, its rows are withdrawn until the next answer. */
vi.mock("../../src/search/slots.js", () => ({
  useResultSlots: () => {
    const [again, setAgain] = useState(0);
    const rows = again === 0 ? world.rows : [];
    return {
      length: rows.length,
      offset: 0,
      storeLength: rows.length,
      hitAt: (i: number) => rows[i] ?? null,
      result: null,
      paint: { shown: [], shownExact: [] },
      store: {
        walker: { atEnd: () => true, atBound: () => true },
        rev: 0,
        ready: again === 0 ? { totalExact: true } : null,
        passState: again === 0 ? "answered" : "idle",
        available: true,
        retry: () => {
          world.asked += 1;
          setAgain((n) => n + 1);
        },
        question: 0,
        askedText: { current: null },
      },
    };
  },
}));
vi.mock("../../src/search/store-pass.js", () => ({ useStoreWindow: () => ({ win: {}, want: () => {} }) }));
vi.mock("../../src/search/keys.js", () => ({
  useSearchKeys: (keys: Keys) => {
    world.keys = keys;
  },
}));

const hit = (id: string): SearchHit => ({ message: { id } as SearchHit["message"], matches: [], score: 1 });
const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const keys = () => world.keys as Keys;

function searching(rows: SearchHit[]) {
  world.rows = rows;
  const onOpen = vi.fn();
  const input: SearchListInput = {
    engine: {} as OhmailEngine,
    scope: false,
    searchBy: "words",
    query: "cedar",
    onExit: "none",
    onQuery: vi.fn(),
    onOpen,
    boxRef: { current: null },
    scrollerRef: { current: null },
    t: (key: string) => key,
  };
  function Field() {
    const model = useSearchList(input);
    return <input aria-label="Search" onKeyDown={() => model.submit()} />;
  }
  render(<Field />);
  /* As a browser runs one press: the field, the microtasks, then the document's binding where it is enabled. */
  const enter = async () => {
    env.IS_REACT_ACT_ENVIRONMENT = false;
    screen
      .getByLabelText("Search")
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    if (keys().cursor >= 0) keys().openAt(keys().cursor);
  };
  return { onOpen, enter };
}

const opened = (onOpen: ReturnType<typeof vi.fn>) =>
  onOpen.mock.calls.map(([found]) => (found as SearchHit).message.id);

afterEach(() => {
  env.IS_REACT_ACT_ENVIRONMENT = true;
  cleanup();
  world.asked = 0;
});

describe("Enter in the search field", () => {
  it("opens a hit only the store knows, and asks the store again", async () => {
    const { onOpen, enter } = searching([hit("cedar")]);
    await enter();
    expect(opened(onOpen)).toEqual(["cedar"]);
    expect(world.asked).toBe(1);
    await vi.waitFor(() => expect(keys().cursor).toBe(-1));
  });

  it("opens the row the cursor stands on", async () => {
    const { onOpen, enter } = searching([hit("cedar"), hit("birch")]);
    env.IS_REACT_ACT_ENVIRONMENT = false;
    keys().step(1);
    await vi.waitFor(() => expect(keys().cursor).toBe(1));
    await enter();
    expect(opened(onOpen)).toEqual(["birch"]);
  });

  it("asks once and opens nothing where no hit stands", async () => {
    const { onOpen, enter } = searching([]);
    await enter();
    expect(opened(onOpen)).toEqual([]);
    expect(world.asked).toBe(1);
  });
});
