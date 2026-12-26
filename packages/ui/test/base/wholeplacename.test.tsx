/** @vitest-environment jsdom */
/**
 * A row keeps its whole place name while typing moves the bold letters: the option's name never comes from the
 * highlighted fragments.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SuggestionList, type SuggestionGroup } from "../../src/base/index.js";

afterEach(() => {
  cleanup();
});

describe("SuggestionList rows keep their whole name", () => {
  it("is the row's whole words whatever the query draws bold", () => {
    const groups: SuggestionGroup[] = [
      { rows: [{ id: "a", primary: "Zürich", secondary: "Seestrasse", tag: "Work" }] },
    ];
    const view = render(<SuggestionList id="pl" label="Places" groups={groups} query="zür" active={null} />);
    expect(screen.getByRole("option", { name: "Zürich Seestrasse Work" })).toBeTruthy();
    view.rerender(<SuggestionList id="pl" label="Places" groups={groups} query="see" active={null} />);
    expect(screen.getByRole("option", { name: "Zürich Seestrasse Work" })).toBeTruthy();
  });

  it("keeps the whole name when no part is typed", () => {
    const groups: SuggestionGroup[] = [{ rows: [{ id: "a", primary: "Zürich" }] }];
    render(<SuggestionList id="pl" label="Places" groups={groups} query="" active={null} />);
    expect(screen.getByRole("option", { name: "Zürich" })).toBeTruthy();
  });
});
