/**
 * WHAT THE TEST ASKS: coming back through history must not raise the keyboard twice. One focus request is one
 * focus: the field takes the request before it focuses, so a field mounted again after the request found it was
 * already taken leaves the keyboard where it stands; a request published while the field stands is taken fresh.
 */
/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, it } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { SearchField } from "../../src/search/SearchField.js";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { createFeed } from "../../src/host/feed.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };

const words = "fern";

function mountField(feed: ReturnType<typeof createFeed<{ select: boolean } | null>>) {
  const boxRef = createRef<HTMLInputElement>();
  const model = {
    query: words,
    person: null,
    boxRef,
    text: words,
    tookMs: 0,
  } as unknown as SearchListModel;
  const view = render(
    <FrameContext.Provider value={{ searchFocus: feed } as FrameInner}>
      <TextProvider locale="en" messages={searchEn as Messages} timeZone="UTC">
        <SearchField model={model} onType={() => {}} onEnter={() => true} named={null} focusOnMount={false} />
      </TextProvider>
    </FrameContext.Provider>,
  );
  return { boxRef, view };
}

afterEach(cleanup);

it("coming back leaves the keyboard down, and a fresh request still takes the field", () => {
  const feed = createFeed<{ select: boolean } | null>({ select: true });
  const buttonRef = createRef<HTMLButtonElement>();
  const outside = render(<button ref={buttonRef}>elsewhere</button>);

  const first = mountField(feed);
  const box = first.view.container.querySelector<HTMLInputElement>("input")!;
  expect(document.activeElement).toBe(box);
  expect(box.selectionStart).toBe(0);
  expect(box.selectionEnd).toBe(words.length);

  first.view.unmount();
  buttonRef.current!.focus();
  const second = mountField(feed);
  expect(document.activeElement).toBe(buttonRef.current);
  expect(feed.read()).toBe(null);

  const box2 = second.view.container.querySelector<HTMLInputElement>("input")!;
  act(() => {
    feed.set({ select: true });
  });
  expect(document.activeElement).toBe(box2);
  expect(box2.selectionStart).toBe(0);
  expect(box2.selectionEnd).toBe(words.length);

  outside.unmount();
});
