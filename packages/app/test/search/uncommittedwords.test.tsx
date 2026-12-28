/**
 * WHAT THE TEST ASKS: while an input method is still writing (isComposing), the field's text reaches the model and
 * not the typing callback, so a half-written operator cannot be completed into a filter. An ordinary change goes
 * to the typing callback only.
 */
/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { SearchField } from "../../src/search/SearchField.js";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { createFeed } from "../../src/host/feed.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };

const query = "is:unread";

function renderField() {
  const boxRef = createRef<HTMLInputElement>();
  const type = vi.fn();
  const onType = vi.fn();
  const model = {
    query,
    person: null,
    boxRef,
    text: query,
    narrowed: false,
    headMs: null,
    type,
  } as unknown as SearchListModel;
  const feed = createFeed<{ select: boolean } | null>(null);
  render(
    <FrameContext.Provider value={{ searchFocus: feed } as FrameInner}>
      <TextProvider locale="en" messages={searchEn as Messages} timeZone="UTC">
        <SearchField model={model} onType={onType} onEnter={() => true} named={null} focusOnMount={false} />
      </TextProvider>
    </FrameContext.Provider>,
  );
  return { box: boxRef.current!, type, onType };
}

afterEach(cleanup);

describe("the search field while an input method writes", () => {
  it("a composing change reaches the model once with the trailing space, and never the typing callback", () => {
    const { box, type, onType } = renderField();
    fireEvent.input(box, { target: { value: `${query} ` }, isComposing: true });
    expect(type).toHaveBeenCalledTimes(1);
    expect(type).toHaveBeenCalledWith(`${query} `);
    expect(onType).not.toHaveBeenCalled();
  });

  it("the finished words reach the typing callback once, although no further change follows", () => {
    const { box, onType } = renderField();
    fireEvent.compositionStart(box);
    fireEvent.input(box, { target: { value: `${query} ` }, isComposing: true });
    fireEvent.compositionEnd(box);
    expect(onType).toHaveBeenCalledTimes(1);
    // The stand-in model never takes the words, so the field still shows its own.
    expect(onType).toHaveBeenCalledWith(query);
  });

  it("an ordinary change reaches only the typing callback once with the full string", () => {
    const { box, type, onType } = renderField();
    fireEvent.input(box, { target: { value: `${query} ` }, isComposing: false });
    expect(onType).toHaveBeenCalledTimes(1);
    expect(onType).toHaveBeenCalledWith(`${query} `);
    expect(type).not.toHaveBeenCalled();
  });
});
