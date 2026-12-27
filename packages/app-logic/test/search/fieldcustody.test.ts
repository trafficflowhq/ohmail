/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { createElement as h, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KeymapContext, useKeymapStore } from "@ohmail/app-logic/keys/keymap";
import { useSearchKeys } from "../../src/search/keys.js";

afterEach(cleanup);

function fieldcustody() {
  const said = { query: vi.fn(), open: vi.fn(), step: vi.fn() };
  function Keys() {
    const box = useRef<HTMLInputElement>(null);
    useSearchKeys({
      t: (key: string) => key,
      searchBy: "words",
      text: "train",
      onQuery: said.query,
      onExit: "none",
      boxRef: box,
      count: 1,
      cursor: 0,
      previewOpen: false,
      walkPreview: false,
      step: said.step,
      openAt: said.open,
    });
    return h("div", null, [
      h("input", { key: "box", ref: box, "aria-label": "Search" }),
      h("textarea", { key: "note", "aria-label": "Note" }),
    ]);
  }
  function Root() {
    return h(KeymapContext.Provider, { value: useKeymapStore() }, h(Keys));
  }
  render(h(Root));
  return {
    box: document.querySelector("input") as HTMLInputElement,
    note: document.querySelector("textarea") as HTMLTextAreaElement,
    said,
  };
}

describe("Search keys keep custody of the box", () => {
  it("stays out of another text field", () => {
    const { note, said } = fieldcustody();
    const enter = fireEvent.keyDown(note, { key: "Enter" });
    const escape = fireEvent.keyDown(note, { key: "Escape" });
    expect(said.open).not.toHaveBeenCalled();
    expect(said.query).not.toHaveBeenCalled();
    expect(enter).toBe(true);
    expect(escape).toBe(true);
  });

  it("still opens and clears from the box itself", () => {
    const { box, said } = fieldcustody();
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(said.open).toHaveBeenCalledWith(0);
    expect(said.query).toHaveBeenCalledWith("");
  });
});
