/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { createElement as h, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KeymapContext, useKeymapStore } from "@ohmail/app-logic/keys/keymap";
import { useSearchKeys } from "../../src/search/keys.js";

afterEach(cleanup);

/** Search's keys over words in its field, opened from a list's own field or not. */
function search(straightBack: boolean) {
  const said = { exit: vi.fn(), query: vi.fn() };
  function Keys() {
    const box = useRef<HTMLInputElement>(null);
    useSearchKeys({
      t: (key: string) => key,
      searchBy: "words",
      text: "glaze",
      onQuery: said.query,
      onExit: said.exit,
      straightBack,
      boxRef: box,
      count: 0,
      cursor: -1,
      previewOpen: false,
      walkPreview: false,
      step: () => undefined,
      openAt: () => undefined,
    });
    return h("input", { ref: box, "aria-label": "Search" });
  }
  function Root() {
    return h(KeymapContext.Provider, { value: useKeymapStore() }, h(Keys));
  }
  render(h(Root));
  return said;
}

describe("Escape in Search", () => {
  it("first clears the words where Search was opened on its own", () => {
    const said = search(false);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(said.query).toHaveBeenCalledWith("");
    expect(said.exit).not.toHaveBeenCalled();
  });

  it("goes straight back to the list whose field opened it, words and all", () => {
    const said = search(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(said.exit).toHaveBeenCalledOnce();
    expect(said.query).not.toHaveBeenCalled();
  });
});
