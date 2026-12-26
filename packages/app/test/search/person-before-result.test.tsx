/**
 * WHAT THE TEST ASKS: Enter while a `from:` or `to:` is being typed picks the first person it names and swallows the
 * key, so the document's Enter binding (opening the previous search result) never also runs. A plain Enter still asks
 * the question and leaves the key for the registry.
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

function renderField(query: string, onEnter: (q: string) => boolean) {
  const spy = vi.fn(onEnter);
  const model = {
    query,
    person: null,
    boxRef: createRef<HTMLInputElement>(),
    text: "bill",
    tookMs: 0,
  } as unknown as SearchListModel;
  const view = render(
    <TextProvider locale="en" messages={searchEn as Messages} timeZone="UTC">
      <SearchField model={model} onType={() => {}} onEnter={spy} named={null} focusOnMount={false} />
    </TextProvider>,
  );
  const input = view.container.querySelector<HTMLInputElement>("input")!;
  return { onEnter: spy, input };
}

/** One fresh, cancelable, bubbling Enter per press, the way the registry sees it. */
function pressEnter(input: HTMLInputElement) {
  const event = createEvent.keyDown(input, { key: "Enter", bubbles: true, cancelable: true });
  input.dispatchEvent(event);
  return event;
}

afterEach(cleanup);

it("Enter with a from: being typed picks the person and swallows the key", () => {
  const { onEnter, input } = renderField("bill from:an", () => true);
  const event = pressEnter(input);
  expect(onEnter).toHaveBeenCalledTimes(1);
  expect(event.defaultPrevented).toBe(true);
});

it("Enter with a to: being typed picks the person and swallows the key", () => {
  const { onEnter, input } = renderField("bill to:an", () => true);
  const event = pressEnter(input);
  expect(onEnter).toHaveBeenCalledTimes(1);
  expect(event.defaultPrevented).toBe(true);
});

it("a plain Enter asks the question and leaves the key unprevented", () => {
  const { onEnter, input } = renderField("bill", () => false);
  const event = pressEnter(input);
  expect(onEnter).toHaveBeenCalledTimes(1);
  expect(event.defaultPrevented).toBe(false);
});
