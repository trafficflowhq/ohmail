/** @vitest-environment jsdom */
/**
 * The open details keep their name through a language switch: while the translation is pending the named
 * dialog stays, an unnamed placeholder waits, and the translated words appear without another press.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FrameNotice } from "../../src/frame/contract.js";
import { NoticeMore } from "../../src/frame/NoticeMore.js";
import { createNoticeStore } from "../../src/frame/notice-store.js";
import { TextProvider } from "../../src/text/index.js";
import { FRAME_WORDS } from "../support/frame-words.js";

let store: ReturnType<typeof createNoticeStore>;

const notice = (title: string, label: string, rows: string[]): FrameNotice => ({
  kind: "offline",
  title,
  more: { label, rows },
});

function view(pending: boolean, locale: "en" | "de" = "en") {
  return (
    <TextProvider locale={locale} messages={FRAME_WORDS[locale]} timeZone="UTC" pending={pending}>
      <NoticeMore store={store} />
    </TextProvider>
  );
}

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

describe("the open notice details keep their name through a language switch", () => {
  it("keeps the named dialog while pending and hides an unnamed placeholder", () => {
    store = createNoticeStore();
    act(() => store.post("mail feed", [notice("Mail", "More", ["Work"])]));
    const { rerender } = render(view(false));
    act(() => store.read()[0]!.acts![0]!.onPress());
    rerender(view(true));
    expect(screen.getByRole("dialog")).toBeTruthy();
    act(() => store.post("mail feed", [notice("", "", [""])]));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(store.readMore()).not.toBeNull();
  });

  it("shows the translated words without another press, and closes with the notice", () => {
    store = createNoticeStore();
    act(() => store.post("mail feed", [notice("Post", "Mehr", ["Arbeit"])]));
    const { rerender } = render(view(false));
    act(() => store.read()[0]!.acts![0]!.onPress());
    rerender(view(false, "de"));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Arbeit");
    act(() => store.post("mail feed", []));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
