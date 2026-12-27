/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FrameNotice } from "../../src/frame/contract.js";
import { NoticeHost } from "../../src/frame/NoticeHost.js";
import { createNoticeStore } from "../../src/frame/notice-store.js";
import { TextProvider } from "../../src/text/index.js";
import { FRAME_WORDS } from "../support/frame-words.js";

afterEach(cleanup);

const offline = (title: string): FrameNotice => ({ kind: "offline", title });

function slot() {
  const store = createNoticeStore();
  render(
    <TextProvider locale="en" messages={FRAME_WORDS.en} timeZone="Europe/Zurich">
      <NoticeHost store={store} place="rail" />
    </TextProvider>,
  );
  return store;
}
const shown = () => screen.getAllByRole("status").map((el) => el.textContent);

describe("two feeds report the same kind", () => {
  /* The two slot identities must differ even though the public ids are the same kind. */
  it("brings the one pressed in the list to the front, and keeps its feed's answer as it changes", () => {
    const store = slot();
    act(() => store.post("feed one", [offline("Notice A")]));
    act(() => store.post("feed two", [offline("Notice B")]));
    expect(shown()).toEqual(["Notice A"]);

    fireEvent.click(screen.getByRole("button", { name: "1 more notice" }));
    const menu = screen.getByRole("menu");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Notice B" }));
    expect(shown()).toEqual(["Notice B"]);

    /* A later answer of the same feed must stay in front: its slot identity does not change. */
    act(() => store.post("feed two", [offline(`B${2}`)]));
    expect(shown()).toEqual([`B${2}`]);
  });

  it("returns to the order when the chosen one leaves, and holds it when the same feed posts again", () => {
    const store = slot();
    act(() => store.post("feed one", [offline("Notice A")]));
    act(() => store.post("feed two", [offline("Notice B")]));
    fireEvent.click(screen.getByRole("button", { name: "1 more notice" }));
    const menu = screen.getByRole("menu");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Notice B" }));
    expect(shown()).toEqual(["Notice B"]);

    /* With the chosen one gone the order stands again: the first in the order is in front. */
    act(() => store.post("feed two", []));
    expect(shown()).toEqual(["Notice A"]);

    act(() => store.post("feed two", [offline("Notice B")]));
    expect(shown()).toEqual(["Notice A"]);
  });
});
