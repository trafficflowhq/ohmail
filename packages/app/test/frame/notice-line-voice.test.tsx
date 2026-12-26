/** @vitest-environment jsdom */
/**
 * The open details read their explanation: with a line the dialog names it through its description and a status
 * announces a change to that same line; without one the description drops away and the rows stay.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FrameNotice } from "../../src/frame/contract.js";
import { NoticeMore } from "../../src/frame/NoticeMore.js";
import { createNoticeStore } from "../../src/frame/notice-store.js";
import { TextProvider } from "../../src/text/index.js";
import { FRAME_WORDS } from "../support/frame-words.js";

let store: ReturnType<typeof createNoticeStore>;

const feedNotice = (line?: string): FrameNotice => ({
  kind: "offline",
  title: "Check mail",
  ...(line === undefined ? {} : { line }),
  more: { label: "More", rows: ["Work", "Home"], ...(line === undefined ? {} : { line }) },
});

function mount(line: string) {
  store = createNoticeStore();
  store.post("feed A", [feedNotice(line)]);
  render(
    <TextProvider locale="en" messages={FRAME_WORDS.en} timeZone="Europe/Zurich">
      <NoticeMore store={store} />
    </TextProvider>,
  );
  act(() => store.read()[0]!.acts![0]!.onPress());
}

const box = () => screen.getByRole("dialog");

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

describe("a notice's open details read their line", () => {
  it("names the line as the dialog description, and announces the change to it", () => {
    mount("Two mailboxes are waiting");
    expect(screen.getByRole("dialog", { description: "Two mailboxes are waiting" })).toBeTruthy();
    act(() => store.post("feed A", [feedNotice("One mailbox is waiting")]));
    expect(screen.getByRole("dialog", { description: "One mailbox is waiting" })).toBeTruthy();
    const said = box().querySelector('[role="status"]');
    expect(said).not.toBeNull();
    expect(said!.textContent).toBe("One mailbox is waiting");
  });

  it("without a line the description drops away and the rows still stand", () => {
    mount("Two mailboxes are waiting");
    act(() => store.post("feed A", [feedNotice()]));
    expect(box().getAttribute("aria-describedby")).toBeNull();
    const rows = [...box().querySelectorAll('[role="listitem"]')].map((r) => r.textContent);
    expect(rows).toEqual(["Work", "Home"]);
  });
});
