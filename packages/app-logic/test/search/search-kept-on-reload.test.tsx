// @vitest-environment jsdom
/**
 * SEARCH KEPT ACROSS A RELOAD. When the typed question settles, the address carries the same words that opening a
 * result writes, so returning to the address shows the question, the filters and the results again. The write
 * replaces the entry: one press of Back still leaves for the place before Search.
 */
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useEffect, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OhmailEngine, SearchHit } from "@ohmail/client-engine";
import { filterOf, NONE_PRESSED, type Pressed } from "../../src/search/facets.js";
import { filtersFromLink, useSearchFilterLink } from "../../src/search/link.js";
import { NO_NARROWING } from "../../src/search/question.js";
import { useSearchList } from "../../src/search/search-list.js";
import type { SearchListModel } from "../../src/search/types.js";

const t = (key: string) => key;
const hit = (id: string): SearchHit => ({ message: { id } as SearchHit["message"], matches: [], score: 1 });

/* The list's store and keys, stood in for: one result stands, and every question asked is recorded. */
const world = vi.hoisted(() => ({ texts: [] as string[], rows: [] as SearchHit[] }));
vi.mock("../../src/search/slots.js", () => ({
  useResultSlots: (_input: unknown, text: string) => {
    if (world.texts.at(-1) !== text) world.texts.push(text);
    return {
      length: world.rows.length,
      offset: 0,
      storeLength: world.rows.length,
      hitAt: (i: number) => world.rows[i] ?? null,
      result: null,
      paint: { shown: [], shownExact: [] },
      store: {
        walker: { atEnd: () => true, atBound: () => true },
        rev: 0,
        ready: { totalExact: true },
        passState: "answered",
        available: true,
        retry: () => {},
        question: 0,
        askedText: { current: null },
      },
    };
  },
}));
vi.mock("../../src/search/store-pass.js", () => ({ useStoreWindow: () => ({ win: {}, want: () => {} }) }));
vi.mock("../../src/search/keys.js", () => ({ useSearchKeys: () => {} }));

/** The address as the shell keeps it: empty words are dropped, so a plain address reads back as no words. */
function addressBook() {
  const start = location.href;
  const written: Array<Record<string, string>> = [];
  const onRefine = vi.fn((words: Record<string, string>) => {
    written.push(words);
    const kept = Object.fromEntries(Object.entries(words).filter(([, value]) => value !== ""));
    history.replaceState(
      null,
      "",
      Object.keys(kept).length > 0 ? `?${new URLSearchParams(kept)}` : location.pathname,
    );
  });
  return {
    start,
    written,
    onRefine,
    read: () => Object.fromEntries(new URLSearchParams(location.search)),
  };
}

/** The filter hook alone, with the address feeding back as it does in the shell. */
function linkProbe(book: ReturnType<typeof addressBook>) {
  return renderHook(
    ({ query, pressed }: { query: string; pressed: Pressed }) => {
      const [words, setWords] = useState<Record<string, string>>(book.read);
      return useSearchFilterLink(
        {
          query,
          openId: null,
          linkWords: words,
          onRefine: (next) => {
            book.onRefine(next);
            setWords(book.read());
          },
        },
        pressed,
        NO_NARROWING,
      );
    },
    { initialProps: { query: "", pressed: NONE_PRESSED } },
  );
}

/** The whole list over the stood-in store, with the field and the model in reach. */
function listProbe(initial: Record<string, string>) {
  const held = { model: null as SearchListModel | null, kept: [] as Array<Record<string, string>> };
  function SearchSeat() {
    const [query, setQuery] = useState(initial.q ?? "");
    const [words, setWords] = useState<Record<string, string>>(initial);
    const boxRef = useRef<HTMLInputElement>(null);
    const scrollerRef = useRef<HTMLDivElement>(null);
    const model = useSearchList({
      engine: {} as OhmailEngine,
      scope: false,
      searchBy: "words",
      query,
      onExit: "none",
      onQuery: setQuery,
      onOpen: () => {},
      boxRef,
      scrollerRef,
      t,
      linkWords: words,
      onRefine: (next) => {
        setWords(next);
        held.kept.push(next);
      },
    });
    useEffect(() => {
      held.model = model;
    });
    return (
      <input
        aria-label="Search"
        ref={boxRef}
        value={query}
        onChange={(event) => model.type(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") model.submit();
        }}
      />
    );
  }
  return { ...render(<SearchSeat />), held };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  world.rows = [];
  world.texts = [];
});

describe("the words a settled search stands for", () => {
  it("reach the address once the typing pauses, not with each letter", () => {
    vi.useFakeTimers();
    const book = addressBook();
    const { rerender, unmount } = linkProbe(book);
    for (const typed of ["i", "in", "inv", "invo", "invoi", "invoic", "invoice", "invoices"]) {
      rerender({ query: typed, pressed: NONE_PRESSED });
    }
    act(() => {
      vi.advanceTimersByTime(900);
    });
    expect(book.written).toHaveLength(0);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(book.written).toHaveLength(1);
    expect(book.read().q).toBe("invoices");
    unmount();
    history.replaceState(null, "", book.start);
  });

  it("leave the address plain once the field is emptied", () => {
    vi.useFakeTimers();
    const book = addressBook();
    const { rerender, unmount } = linkProbe(book);
    rerender({ query: "invoice", pressed: NONE_PRESSED });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(book.read().q).toBe("invoice");
    rerender({ query: "", pressed: NONE_PRESSED });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(book.read()).toEqual({});
    expect(book.written).toHaveLength(2);
    unmount();
    history.replaceState(null, "", book.start);
  });

  it("keep a filter alone on the address, written once", () => {
    vi.useFakeTimers();
    const book = addressBook();
    const refine = filterOf({ group: "refine" }, t);
    const { rerender, unmount } = linkProbe(book);
    rerender({ query: "", pressed: [refine] });
    expect(book.read().files).toBe("1");
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(book.written).toHaveLength(1);
    expect(filtersFromLink(book.read(), t)).toEqual([refine]);
    unmount();
    history.replaceState(null, "", book.start);
  });

  it("leave Search for the place before it in one press of Back", async () => {
    vi.useFakeTimers();
    const book = addressBook();
    history.pushState(null, "", "?before=search");
    history.pushState(null, "", location.pathname);
    const depth = history.length;
    const { rerender, unmount } = linkProbe(book);
    rerender({ query: "invoice", pressed: NONE_PRESSED });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(book.read().q).toBe("invoice");
    // The write replaced the entry: Back leaves the search itself, not a step per letter.
    expect(history.length).toBe(depth);
    vi.useRealTimers();
    const popped = vi.fn();
    addEventListener("popstate", popped);
    history.back();
    await vi.waitFor(() => expect(popped).toHaveBeenCalled());
    expect(new URLSearchParams(location.search).get("before")).toBe("search");
    removeEventListener("popstate", popped);
    unmount();
    history.replaceState(null, "", book.start);
  });
});

describe("the search kept across a reload", () => {
  it("carry the settled words on the address, and a remount from it shows the same question", () => {
    vi.useFakeTimers();
    world.rows = [hit("invoice-one")];
    const first = listProbe({});
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "invoice" } });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(first.held.kept).toHaveLength(1);
    expect(first.held.kept[0].q).toBe("invoice");
    act(() => {
      first.held.model?.pick({ group: "refine" });
    });
    expect(first.held.kept.at(-1)?.q).toBe("invoice");
    expect(first.held.kept.at(-1)?.files).toBe("1");
    const address = { ...first.held.kept.at(-1) };
    first.unmount();

    const second = listProbe(address);
    const field = screen.getByLabelText<HTMLInputElement>("Search");
    expect(field.value).toBe("invoice");
    expect(second.held.model?.filtered).toBe(true);
    expect(second.held.model?.length).toBe(1);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(second.held.kept).toHaveLength(0);
  });

  it("keep the caret and the focus, and ask the store nothing new, when the address is written", () => {
    vi.useFakeTimers();
    world.rows = [hit("invoice-one")];
    const seat = listProbe({});
    const field = screen.getByLabelText<HTMLInputElement>("Search");
    field.focus();
    fireEvent.change(field, { target: { value: "invoice" } });
    field.setSelectionRange(3, 3);
    const asked = world.texts.length;
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(seat.held.kept[0].q).toBe("invoice");
    expect(field.value).toBe("invoice");
    expect(field.selectionStart).toBe(3);
    expect(document.activeElement).toBe(field);
    expect(world.texts.length).toBe(asked);
  });

  it("write the words at once when Enter is pressed", () => {
    vi.useFakeTimers();
    world.rows = [hit("invoice-one")];
    const seat = listProbe({});
    const field = screen.getByLabelText<HTMLInputElement>("Search");
    fireEvent.change(field, { target: { value: "invoice" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(seat.held.kept).toHaveLength(1);
    expect(seat.held.kept[0].q).toBe("invoice");
  });
});
