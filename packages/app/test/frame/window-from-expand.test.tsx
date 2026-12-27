/** @vitest-environment jsdom */
/*
 * A folded card's Expand button stands inside the card, not on it: the window chord there must open
 * the card's letter, not the whole mail window. A conversation id between card and button wins over the card's id.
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
  it(`the chord on a folded card's Expand button opens its letter in ${place}`, () => {
    render(
      <Shell place={place}>
        <WindowKeys />
        <div className="st-item" data-stream-item="cedar">
          <div className="oh-message-more">
            <button aria-expanded={false}>Expand</button>
          </div>
        </div>
      </Shell>,
    );
    const button = screen.getByRole("button");
    button.focus();
    fireEvent.keyDown(button, chord);
    expect(reserveSpy, "the Expand press reserved the wrong window").toHaveBeenCalledTimes(1);
    expect(reserveSpy).toHaveBeenCalledWith({ kind: "reader", id: "cedar", owner: "local" });
  });
}

it("a conversation id between the card and the button wins over the card's id", () => {
  render(
    <Shell place="news">
      <WindowKeys />
      <div className="st-item" data-stream-item="cedar">
        <div data-conv-id="oak">
          <div className="oh-message-more">
            <button aria-expanded={false}>Expand</button>
          </div>
        </div>
      </div>
    </Shell>,
  );
  const button = screen.getByRole("button");
  button.focus();
  fireEvent.keyDown(button, chord);
  expect(reserveSpy, "the Expand press reserved more than one window").toHaveBeenCalledTimes(1);
  expect(reserveSpy).toHaveBeenCalledWith({ kind: "reader", id: "oak", owner: "local" });
});
