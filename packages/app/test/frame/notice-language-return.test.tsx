/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FrameNotice } from "../../src/frame/contract.js";
import { NoticeHost } from "../../src/frame/NoticeHost.js";
import { createNoticeStore } from "../../src/frame/notice-store.js";
import { TextProvider } from "../../src/text/index.js";
import { FRAME_WORDS } from "../support/frame-words.js";

afterEach(cleanup);

const offline: FrameNotice = { kind: "offline", title: "Offline" };
const check: FrameNotice = { kind: "calendarConnection", title: "Check" };
const prüfen: FrameNotice = { kind: "calendarConnection", title: "Prüfen" };

describe("language change while a notice is held in front", () => {
  function view(store: ReturnType<typeof createNoticeStore>, locale: "en" | "de", pending: boolean) {
    return (
      <TextProvider locale={locale} messages={FRAME_WORDS[locale]} timeZone="UTC" pending={pending}>
        <NoticeHost store={store} place="rail" />
      </TextProvider>
    );
  }

  it("keeps the notice in front after the translation arrives", () => {
    const store = createNoticeStore();
    act(() => store.post("connection", [offline]));
    act(() => store.post("calendar", [check]));

    const { rerender } = render(view(store, "en", false));
    fireEvent.click(screen.getByRole("button", { name: "1 more notice" }));
    const menu = screen.getByRole("menu");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Check" }));

    expect(screen.getByRole("status").textContent).toContain("Check");

    rerender(view(store, "en", true));
    act(() => store.post("calendar", [{ kind: "calendarConnection", title: "" }]));
    expect(screen.getAllByRole("status").map((el) => el.textContent)).toEqual(["Offline"]);

    rerender(view(store, "en", true));
    act(() => store.post("calendar", [prüfen]));
    rerender(view(store, "de", false));

    expect(screen.getByRole("status").textContent).toContain("Prüfen");
  });

  it("drops the front only when the notice is actually gone", () => {
    const store = createNoticeStore();
    act(() => store.post("connection", [offline]));
    act(() => store.post("calendar", [check]));

    const { rerender } = render(view(store, "en", false));
    fireEvent.click(screen.getByRole("button", { name: "1 more notice" }));
    const menu = screen.getByRole("menu");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Check" }));
    expect(screen.getByRole("status").textContent).toContain("Check");

    act(() => store.post("calendar", []));
    expect(screen.getAllByRole("status").map((el) => el.textContent)).toEqual(["Offline"]);

    act(() => store.post("calendar", [prüfen]));
    expect(screen.getAllByRole("status").map((el) => el.textContent)).toEqual(["Offline"]);
  });
});
