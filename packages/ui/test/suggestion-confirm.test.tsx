/** @vitest-environment jsdom */
/**
 * The final Enter of an input method: a keyboard reports Enter with keyCode 229 while it is still working on the
 * text. That Enter is not a person's decision; the field must leave it alone and only take the row on a plain
 * Enter that follows.
 */
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { SuggestionList, useSuggestions, type SuggestionRow, type SuggestionVia } from "../src/base/index.js";

afterEach(() => {
  cleanup();
});

const row = (id: string, primary: string): SuggestionRow => ({ id, primary });

function Field(props: { onTake: (row: SuggestionRow, via: SuggestionVia) => void }) {
  const [text, setText] = useState("");
  const suggestions = useSuggestions({
    id: "cf",
    text,
    onText: setText,
    own: () => [{ rows: [row("first", "A"), row("second", "B")] }],
    free: false,
    onTake: props.onTake,
  });
  return (
    <div>
      <input aria-label="Place" {...suggestions.field} />
      <SuggestionList {...suggestions.list} label="Place suggestions" placement="inline" />
    </div>
  );
}

const field = () => screen.getByLabelText("Place") as HTMLInputElement;
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const key = (name: string, more: Record<string, unknown> = {}) => {
  const event = createEvent.keyDown(field(), { key: name, ...more });
  fireEvent(field(), event);
  return event;
};
/** The Enter an input method reports while it works on the text: native keyCode 229, not composing. */
const methodEnter = () => {
  const event = createEvent.keyDown(field(), { key: "Enter", isComposing: false });
  Object.defineProperty(event, "keyCode", { value: 229 });
  fireEvent(field(), event);
  return event;
};
const on = () => screen.queryByRole("option", { selected: true })?.textContent ?? null;

describe("the final Enter of an input method", () => {
  it("leaves a keyCode 229 Enter to the method, then takes the row on a plain Enter", () => {
    const takes: [SuggestionRow, SuggestionVia][] = [];
    render(<Field onTake={(row, via) => takes.push([row, via])} />);
    type("ab");
    expect(field().getAttribute("aria-expanded")).toBe("true");
    key("ArrowDown");
    expect(on()).toBe("B");
    const act = field().getAttribute("aria-activedescendant");
    const enter = methodEnter();
    expect(takes).toHaveLength(0);
    expect(enter.defaultPrevented).toBe(false);
    expect(field().getAttribute("aria-expanded")).toBe("true");
    expect(field().getAttribute("aria-activedescendant")).toBe(act);
    expect(on()).toBe("B");
    key("Enter");
    expect(takes).toEqual([[{ id: "second", primary: "B" }, "enter"]]);
  });

  it("keeps a composing arrow from moving, and closes on Escape without taking", () => {
    const takes: [SuggestionRow, SuggestionVia][] = [];
    render(<Field onTake={(row, via) => takes.push([row, via])} />);
    type("ab");
    expect(on()).toBe("A");
    const composing = key("ArrowDown", { isComposing: true });
    expect(composing.defaultPrevented).toBe(false);
    expect(on()).toBe("A");
    key("ArrowDown");
    expect(on()).toBe("B");
    key("Escape");
    expect(field().getAttribute("aria-expanded")).toBe("false");
    expect(takes).toHaveLength(0);
  });
});
