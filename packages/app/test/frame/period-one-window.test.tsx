/** @vitest-environment jsdom */
/*
 * One press of the window chord opens one window. The key held down keeps sending repeats while it is
 * pressed, and every repeat arrived at the binding as its own press, so one hold opened a reader per
 * repeat. The binding must consume its repeats without opening again.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { KeymapContext, useKeymapStore } from "@ohmail/app-logic/keys";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { WindowHostProvider, WindowKeys } from "../../src/frame/windows.js";
import { TextProvider } from "../../src/text/index.js";
import frameEn from "../../messages/frame.en.json" with { type: "json" };

const chord = { key: ">", code: "Period", ctrlKey: true, shiftKey: true };

const frame = {
  api: {
    plan: { device: "desktop", size: "expanded" },
    host: { session: { scope: "local" }, device: { build: { surface: "desktop" } } },
    route: { place: "ohbox", stage: null },
    over: null,
    product: "mail",
  },
} as unknown as FrameInner;

let reserveSpy: ReturnType<typeof vi.fn>;
let openSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  openSpy = vi.fn(() => true);
  reserveSpy = vi.fn(() => ({ open: openSpy, cancel: vi.fn() }));
});
afterEach(cleanup);

function Shell({ children }: { children: ReactNode }) {
  return (
    <TextProvider locale="en" messages={frameEn} timeZone="UTC">
      <FrameContext.Provider value={frame}>
        <KeymapContext.Provider value={useKeymapStore()}>
          <WindowHostProvider host={{ reserve: reserveSpy, current: null, close: vi.fn(), title: vi.fn() }}>
            {children}
          </WindowHostProvider>
        </KeymapContext.Provider>
      </FrameContext.Provider>
    </TextProvider>
  );
}

it("opens the letter's window once per press: the repeats of one hold do not open again", () => {
  render(
    <Shell>
      <WindowKeys />
      <button data-message-id="m1">the letter</button>
    </Shell>,
  );
  const row = screen.getByRole("button");
  fireEvent.keyDown(row, chord);
  fireEvent.keyDown(row, { ...chord, repeat: true });
  fireEvent.keyDown(row, { ...chord, repeat: true });
  expect(reserveSpy, "the repeats of one hold opened more windows").toHaveBeenCalledTimes(1);
  expect(openSpy, "the repeats of one hold opened more windows").toHaveBeenCalledTimes(1);
  expect(reserveSpy).toHaveBeenCalledWith({ kind: "reader", id: "m1", owner: "local" });
});

it("opens again on the next press once the key was released", () => {
  render(
    <Shell>
      <WindowKeys />
      <button data-message-id="m1">the letter</button>
    </Shell>,
  );
  const row = screen.getByRole("button");
  fireEvent.keyDown(row, chord);
  expect(reserveSpy, "the first press opened nothing").toHaveBeenCalledTimes(1);
  fireEvent.keyUp(row, chord);
  fireEvent.keyDown(row, chord);
  expect(reserveSpy, "the press after the release opened nothing").toHaveBeenCalledTimes(2);
  expect(openSpy, "the press after the release opened nothing").toHaveBeenCalledTimes(2);
});
