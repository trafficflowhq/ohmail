/**
 * WHAT THE TEST ASKS: the time shown at the field's end is the wait that was measured, never the device pass's own
 * time. A mailbox result without a measured wait says nothing; once measured it says its own number.
 */
/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { SearchField } from "../../src/search/SearchField.js";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { createFeed } from "../../src/host/feed.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };

const words = "fern";

function renderWith(headMs: number | null, tookMs: number) {
  const boxRef = createRef<HTMLInputElement>();
  const model = {
    query: words,
    person: null,
    boxRef,
    text: words,
    narrowed: false,
    tookMs,
    headMs,
  } as unknown as SearchListModel;
  const feed = createFeed<{ select: boolean } | null>(null);
  return render(
    <FrameContext.Provider value={{ searchFocus: feed } as FrameInner}>
      <TextProvider locale="en" messages={searchEn as Messages} timeZone="UTC">
        <SearchField model={model} onType={() => {}} onEnter={() => true} named={null} focusOnMount={false} />
      </TextProvider>
    </FrameContext.Provider>,
  );
}

afterEach(cleanup);

describe("the time at the field's end", () => {
  it("an unmeasured mailbox result says no time, then the measured wait", () => {
    const first = renderWith(null, 7);
    expect(first.container.querySelector(".oh-findfield-took")).toBe(null);
    first.unmount();

    const second = renderWith(91, 7);
    expect(second.container.querySelector(".oh-findfield-took")!.textContent).toContain("91 ms");
  });

  it("the device answer says its own time", () => {
    const view = renderWith(7, 7);
    act(() => {
      /* nothing pending: the number stands as rendered. */
    });
    expect(view.container.querySelector(".oh-findfield-took")!.textContent).toContain("7 ms");
  });
});
