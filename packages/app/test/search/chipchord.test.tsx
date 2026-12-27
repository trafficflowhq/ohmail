/**
 * WHAT THE TEST ASKS: the search field's Enter and Backspace answer their chords, not just their keys.
 * Alt+Backspace and Ctrl+Enter belong to other gestures and must pass through unprevented with neither
 * person dropped nor question asked; an already-prevented Enter was not for this field at all. Only a
 * bare Backspace in an empty field drops the person.
 */
/** @vitest-environment jsdom */
import { cleanup, createEvent, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { SearchField } from "../../src/search/SearchField.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };

vi.mock("../../src/frame/commands.js", () => ({
  useSearchFocus: () => ({ read: () => null, subscribe: () => () => {} }),
}));

const setPerson = { address: "sender@example.com", name: null, dir: "from" as const };

function renderField(query: string, person: typeof setPerson | null) {
  const drop = vi.fn();
  const model = {
    query,
    person,
    boxRef: createRef<HTMLInputElement>(),
    text: "",
    tookMs: 0,
    setPerson: drop,
  } as unknown as SearchListModel;
  const ask = vi.fn(() => true);
  const view = render(
    <TextProvider locale="en" messages={searchEn as Messages} timeZone="UTC">
      <SearchField model={model} onType={() => {}} onEnter={ask} named={null} focusOnMount={false} />
    </TextProvider>,
  );
  const input = view.container.querySelector<HTMLInputElement>("input")!;
  return { input, drop, ask };
}

/** One fresh, cancelable, bubbling keydown per press, the way the registry sees it. */
function press(input: HTMLInputElement, init: KeyboardEventInit) {
  const event = createEvent.keyDown(input, { bubbles: true, cancelable: true, ...init });
  input.dispatchEvent(event);
  return event;
}

afterEach(cleanup);

it("Alt+Backspace is no one's to drop: the person stays and the key passes", () => {
  const { input, drop } = renderField("", setPerson);
  const event = press(input, { key: "Backspace", altKey: true });
  expect(event.defaultPrevented).toBe(false);
  expect(drop).not.toHaveBeenCalled();
});

it("Ctrl+Enter is no question: nothing is asked and the key passes", () => {
  const { input, ask } = renderField("bill from:an", null);
  const event = press(input, { key: "Enter", ctrlKey: true });
  expect(event.defaultPrevented).toBe(false);
  expect(ask).not.toHaveBeenCalled();
});

it("an already-prevented Enter was answered elsewhere: nothing is asked", () => {
  const { input, ask } = renderField("bill from:an", null);
  const event = createEvent.keyDown(input, { key: "Enter", bubbles: true, cancelable: true });
  event.preventDefault();
  input.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(ask).not.toHaveBeenCalled();
});

it("a bare Backspace in an empty field drops the person and swallows the key", () => {
  const { input, drop } = renderField("", setPerson);
  const event = press(input, { key: "Backspace" });
  expect(event.defaultPrevented).toBe(true);
  expect(drop).toHaveBeenCalledTimes(1);
  expect(drop).toHaveBeenCalledWith(null);
});
