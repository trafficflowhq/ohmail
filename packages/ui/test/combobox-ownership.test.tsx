/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { FindField, SuggestionList, useSuggestions } from "../src/base/index.js";

afterEach(cleanup);

/** The fixture from the primitives tests, with an inline list. */
function Find({ controls }: { controls?: string }) {
  const [text, setText] = useState("");
  const offers = useSuggestions({
    id: "find-list",
    text,
    onText: setText,
    own: (typed) => [{ rows: typed ? [{ id: "seen", primary: "Seen", secondary: "Winterthur" }] : [] }],
    free: true,
    onTake: (row) => setText(row.primary),
  });
  return (
    <>
      <FindField label="Place" value={text} sign="place" suggests={offers.field} controls={controls} />
      <SuggestionList {...offers.list} label="Place suggestions" placement="inline" />
    </>
  );
}

describe("FindField ownership", () => {
  it("the open combobox controls the list it shows, and its keys reach the option", () => {
    render(<Find />);
    const field = screen.getByRole("combobox", { name: "Place" }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "se" } });
    expect(field.getAttribute("aria-expanded")).toBe("true");
    expect(field.getAttribute("aria-controls")).toBe("find-list");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    const activeId = field.getAttribute("aria-activedescendant");
    expect(activeId).toBeTruthy();
    const active = document.getElementById(activeId!);
    expect(active).not.toBeNull();
    expect(active!.textContent).toContain("Seen");
    expect(document.getElementById("find-list")!.contains(active!)).toBe(true);
    fireEvent.click(screen.getByRole("option"));
    expect(field.value).toBe("Seen");
    expect(field.getAttribute("aria-expanded")).toBe("false");
    expect(field.getAttribute("aria-controls")).toBeNull();
  });

  it("shut the field controls the given list, open the suggestions, shut again the given list", () => {
    render(
      <>
        <Find controls="results" />
        <div id="results" />
      </>,
    );
    const field = screen.getByRole("combobox", { name: "Place" }) as HTMLInputElement;
    expect(field.getAttribute("aria-controls")).toBe("results");
    fireEvent.change(field, { target: { value: "se" } });
    expect(field.getAttribute("aria-controls")).toBe("find-list");
    fireEvent.keyDown(field, { key: "Escape" });
    expect(field.getAttribute("aria-expanded")).toBe("false");
    expect(field.getAttribute("aria-controls")).toBe("results");
  });

  it("a plain field without suggestions still controls the list it is given", () => {
    render(<FindField label="Search" value="" controls="results" onChange={() => undefined} />);
    const box = screen.getByRole("textbox", { name: "Search" });
    expect(box.getAttribute("aria-controls")).toBe("results");
  });
});
