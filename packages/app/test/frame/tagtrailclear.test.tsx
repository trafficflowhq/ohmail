/** @vitest-environment jsdom */
/**
 * A WAY BACK FROM A LETTER KEEPS THE WORDS OF THE TAG IT LEAVES ONLY WHILE THE TAG IS THE SAME: opening a letter and
 * coming back to the same tag shows the list as it was, but a route that names another tag, or no tag at all, is
 * another list, and its field stands empty.
 */
import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { createQuickStore, QuickScope } from "@ohmail/app-logic/lists/quick-find";
import type { Route } from "../../src/frame/contract.js";
import { useListWords } from "../../src/frame/list-words.js";

afterEach(cleanup);

function route(over: Partial<Route> = {}): Route {
  return { place: "tags", sub: "cedar", open: null, stage: null, words: {}, ...over };
}

/** The address puts an older route in place with no press of a button: only the props change, as on a way back. */
function walk() {
  const store = createQuickStore();
  const view = renderHook((props: { here: Route }) => useListWords(props.here, (_, next) => next), {
    initialProps: { here: route() },
    wrapper: ({ children }: { children: ReactNode }) => (
      <QuickScope.Provider value={store}>{children}</QuickScope.Provider>
    ),
  });
  return { store, arrive: view.rerender };
}

describe("the words a tag's field holds on a way back", () => {
  it("stay while a letter of that same tag is open", () => {
    const { store, arrive } = walk();
    arrive({ here: route({ sub: "birch" }) });
    act(() => store.setQuickWords("tags", "invoice"));
    act(() => store.widenQuick("tags"));
    arrive({ here: route({ sub: "birch", open: "letter" }) });
    expect(store.quickTypedOf("tags")).toBe("invoice");
    expect(store.quickStateOf("tags")).toEqual({ words: "invoice", widened: true });
  });

  it("go when the route names another tag, and again when it names all tags", () => {
    const { store, arrive } = walk();
    arrive({ here: route({ sub: "birch" }) });
    act(() => store.setQuickWords("tags", "invoice"));
    act(() => store.widenQuick("tags"));
    arrive({ here: route({ sub: "birch", open: "letter" }) });
    arrive({ here: route({ sub: "cedar" }) });
    expect(store.quickTypedOf("tags")).toBe("");
    expect(store.quickStateOf("tags")).toEqual({ words: "", widened: false });
    act(() => store.setQuickWords("tags", "invoice"));
    arrive({ here: route({ sub: null }) });
    expect(store.quickTypedOf("tags")).toBe("");
    expect(store.quickStateOf("tags")).toEqual({ words: "", widened: false });
  });
});
