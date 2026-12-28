/** @vitest-environment jsdom */
/* A letter's ordinary menu stands inside the conversation column of another letter: the chord on its row must run it. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { KeymapContext, useKeymapStore } from "@ohmail/app-logic/keys";
import { Menu, MenuItem } from "@ohmail/ui/base";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { useOpenWindow, WindowHostProvider, WindowKeys } from "../../src/frame/windows.js";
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
let closeSpy: ReturnType<typeof vi.fn>;
let pressSpy: ReturnType<typeof vi.fn>;
let anchor: HTMLButtonElement;
beforeEach(() => {
  reserveSpy = vi.fn(() => ({ open: vi.fn(() => true), cancel: vi.fn() }));
  closeSpy = vi.fn();
  pressSpy = vi.fn();
  anchor = document.createElement("button");
});
afterEach(() => {
  cleanup();
  anchor.remove();
});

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
function ColumnChild({ withShortcut }: { withShortcut: boolean }) {
  const windows = useOpenWindow();
  if (!windows) return null;
  return (
    <div data-read-column="m2">
      <Menu open label="Letter" anchor={anchor} onClose={closeSpy}>
        <MenuItem
          shortcut={withShortcut ? windows.shortcut : undefined}
          onPress={() => {
            closeSpy();
            pressSpy();
            windows.open({ kind: "reader", id: "m1" });
          }}
        >
          Open letter in a window
        </MenuItem>
      </Menu>
    </div>
  );
}
it("runs the printed row of an ordinary menu inside another letter's column", () => {
  render(
    <Shell>
      <WindowKeys />
      <ColumnChild withShortcut />
    </Shell>,
  );
  const item = screen.getByRole("menuitem");
  item.focus();
  fireEvent.keyDown(item, chord);
  expect(closeSpy, "the press did not close the menu").toHaveBeenCalledTimes(1);
  expect(pressSpy, "the printed row did not run").toHaveBeenCalledTimes(1);
  expect(reserveSpy, "the chord reserved no window for the printed row").toHaveBeenCalledTimes(1);
  expect(reserveSpy).toHaveBeenCalledWith({ kind: "reader", id: "m1", owner: "local" });
});
it("keeps the column's own letter when the row names no shortcut", () => {
  render(
    <Shell>
      <WindowKeys />
      <ColumnChild withShortcut={false} />
    </Shell>,
  );
  const item = screen.getByRole("menuitem");
  item.focus();
  fireEvent.keyDown(item, chord);
  expect(pressSpy, "the row ran with no shortcut on it").not.toHaveBeenCalled();
  expect(reserveSpy, "the chord reserved no window for the column").toHaveBeenCalledTimes(1);
  expect(reserveSpy).toHaveBeenCalledWith({ kind: "reader", id: "m2", owner: "local" });
});
