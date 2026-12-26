/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { createElement as h, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KeymapContext, useKeymapStore } from "@ohmail/app-logic/keys/keymap";
import { useSearchKeys } from "../../src/search/keys.js";

afterEach(cleanup);

/** Search over words with hits, so the cursor bindings are live. */
function search() {
  const said = { exit: vi.fn(), step: vi.fn(), openAt: vi.fn() };
  function Keys() {
    const box = useRef<HTMLInputElement>(null);
    const [text, setText] = useState("glaze");
    useSearchKeys({
      t: (key: string) => key,
      searchBy: "words",
      text,
      onQuery: setText,
      onExit: said.exit,
      straightBack: false,
      boxRef: box,
      count: 2,
      cursor: 1,
      previewOpen: false,
      walkPreview: false,
      step: said.step,
      openAt: said.openAt,
    });
    return h("input", { ref: box, "aria-label": "Search", value: text, readOnly: true });
  }
  function Root() {
    return h(KeymapContext.Provider, { value: useKeymapStore() }, h(Keys));
  }
  render(h(Root));
  return said;
}

describe("Search keys on one press", () => {
  it("a repeated Escape after the words are cleared stays inside Search", () => {
    const said = search();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.keyDown(document, { key: "Escape", repeat: true });
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Search"]')?.value).toBe("");
    expect(said.exit).not.toHaveBeenCalled();
  });

  it("one fresh Escape after clearing exits", () => {
    const said = search();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(said.exit).toHaveBeenCalledOnce();
  });

  it("repeated Enter opens nothing, a fresh one opens the cursor's hit", () => {
    const said = search();
    fireEvent.keyDown(document, { key: "Enter", repeat: true });
    expect(said.openAt).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Enter" });
    expect(said.openAt).toHaveBeenCalledOnce();
    expect(said.openAt).toHaveBeenCalledWith(1);
  });

  it("ArrowDown still repeats", () => {
    const said = search();
    fireEvent.keyDown(document, { key: "ArrowDown", repeat: true });
    expect(said.step).toHaveBeenCalledWith(1);
  });
});
