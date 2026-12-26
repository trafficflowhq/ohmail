/** @vitest-environment jsdom */
/*
 * The window chord on a focused expanded card (news, receipts) must open that letter's reader window,
 * not the general mail window: the card carries its id in data-stream-item once it stands open.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { KeymapContext, useKeymapStore } from "@ohmail/app-logic/keys";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { WindowHostProvider, WindowKeys } from "../../src/frame/windows.js";
import { TextProvider } from "../../src/text/index.js";
import frameEn from "../../messages/frame.en.json" with { type: "json" };

const chord = { key: ">", code: "Period", ctrlKey: true, shiftKey: true };

function frameFor(place: string) {
  return {
    api: {
      plan: { device: "desktop", size: "expanded" },
      host: { session: { scope: "local" }, device: { build: { surface: "desktop" } } },
      route: { place, stage: null },
      over: null,
      product: "mail",
    },
  } as unknown as FrameInner;
}

let reserveSpy: ReturnType<typeof vi.fn>;
let openSpy: ReturnType<typeof vi.fn>;

afterEach(cleanup);

function Shell({ place, children }: { place: string; children: ReactNode }) {
  reserveSpy = vi.fn(() => ({ open: openSpy, cancel: vi.fn() }));
  openSpy = vi.fn(() => true);
  return (
    <TextProvider locale="en" messages={frameEn} timeZone="UTC">
      <FrameContext.Provider value={frameFor(place)}>
        <KeymapContext.Provider value={useKeymapStore()}>
          <WindowHostProvider host={{ reserve: reserveSpy, current: null, close: vi.fn(), title: vi.fn() }}>
            {children}
          </WindowHostProvider>
        </KeymapContext.Provider>
      </FrameContext.Provider>
    </TextProvider>
  );
}

for (const place of ["news", "receipts"] as const) {
  it(`the window chord on the focused expanded card opens its letter in ${place}`, () => {
    render(
      <Shell place={place}>
        <WindowKeys />
        <div className="st-item" tabIndex={0} data-stream-item="cedar" role="group" />
      </Shell>,
    );
    const item = document.querySelector<HTMLElement>("[data-stream-item]")!;
    item.focus();
    fireEvent.keyDown(item, chord);
    expect(reserveSpy, "the card's press reserved the wrong window").toHaveBeenCalledTimes(1);
    expect(reserveSpy).toHaveBeenCalledWith({ kind: "reader", id: "cedar", owner: "local" });
  });
}

it("the inner letter's id wins over the card's own id", () => {
  render(
    <Shell place="news">
      <WindowKeys />
      <div className="st-item" tabIndex={0} data-stream-item="cedar" role="group">
        <button data-message-id="oak">the letter</button>
      </div>
    </Shell>,
  );
  const inner = screen.getByRole("button");
  inner.focus();
  fireEvent.keyDown(inner, chord);
  expect(reserveSpy, "the inner press reserved more than one window").toHaveBeenCalledTimes(1);
  expect(reserveSpy).toHaveBeenCalledWith({ kind: "reader", id: "oak", owner: "local" });
});
