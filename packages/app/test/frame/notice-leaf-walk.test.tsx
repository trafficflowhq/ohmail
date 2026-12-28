/** @vitest-environment jsdom */
/**
 * The notice's rows are many: Tab must walk the keys from the way out into the scrollable list of details and back
 * again. A plain dialog with a boolean list keeps its body out of the Tab cycle, as before.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Dialog } from "@ohmail/ui/base";
import type { FrameNotice } from "../../src/frame/contract.js";
import { NoticeMore } from "../../src/frame/NoticeMore.js";
import { createNoticeStore } from "../../src/frame/notice-store.js";
import { TextProvider } from "../../src/text/index.js";
import { FRAME_WORDS } from "../support/frame-words.js";

let store: ReturnType<typeof createNoticeStore>;

const manyNotice: FrameNotice = {
  kind: "offline",
  title: "Check mail",
  more: { label: "More", rows: Array.from({ length: 40 }, (_, index) => `Issue ${index + 1}`) },
};

function mountNotice() {
  store = createNoticeStore();
  store.post("feed A", [manyNotice]);
  render(
    <TextProvider locale="en" messages={FRAME_WORDS.en} timeZone="Europe/Zurich">
      <NoticeMore store={store} />
    </TextProvider>,
  );
  act(() => store.read()[0]!.acts![0]!.onPress());
}

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

describe("the notice's scrollable list of details takes the keys by Tab", () => {
  it("walks from the way out into the list and back, over the rows", () => {
    mountNotice();
    const close = screen.getByRole("button");
    const list = screen.getByRole("list");
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: "Tab" });
    expect(document.activeElement).toBe(list);
    fireEvent.keyDown(list, { key: "Tab" });
    expect(document.activeElement).toBe(close);
  });

  it("a plain dialog with a boolean list keeps its body out of the Tab cycle", () => {
    render(
      <Dialog open onClose={() => {}} title="Details" cancel={{ label: "Close" }} list>
        <p role="listitem">One thing</p>
      </Dialog>,
    );
    expect(screen.getByRole("list").tabIndex).toBe(-1);
  });
});
