/** @vitest-environment jsdom */
/* A context menu stands outside its opener: a chord pressed on its row must run that row. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { KeymapContext, useKeymapStore } from "@ohmail/app-logic/keys";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { MailRowMenu } from "../../src/frame/ContextMenu.js";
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
let anchor: HTMLButtonElement;

beforeEach(() => {
  reserveSpy = vi.fn(() => ({ open: vi.fn(() => true), cancel: vi.fn() }));
  closeSpy = vi.fn();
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
function MenuChild() {
  const windows = useOpenWindow();
  if (!windows) return null;
  return (
    <MailRowMenu
      label="Switch to a window"
      target={{ at: { x: 10, y: 20 }, anchor }}
      onClose={closeSpy}
      items={[
        {
          label: windows.label,
          shortcut: windows.shortcut,
          onPress: () => windows.open({ kind: "cal" }),
        },
      ]}
      portal
    />
  );
}
it("runs the menu row the chord is printed on, and only once", () => {
  render(
    <Shell>
      <WindowKeys />
      <MenuChild />
    </Shell>,
  );
  const item = screen.getByRole("menuitem");
  item.focus();
  fireEvent.keyDown(item, { ...chord, repeat: true });
  expect(closeSpy, "a repeat of the hold ran the row").not.toHaveBeenCalled();
  expect(reserveSpy, "a repeat of the hold opened a window").not.toHaveBeenCalled();
  fireEvent.keyDown(item, chord);
  expect(closeSpy, "the press did not close the menu").toHaveBeenCalledTimes(1);
  expect(reserveSpy, "the press did not open one window").toHaveBeenCalledTimes(1);
  expect(reserveSpy).toHaveBeenCalledWith({ kind: "cal", owner: "local" });
});

it("keeps the ordinary product window when no menu row names it", () => {
  render(
    <Shell>
      <WindowKeys />
      <button>the place</button>
    </Shell>,
  );
  const row = screen.getByRole("button");
  fireEvent.keyDown(row, chord);
  expect(reserveSpy, "the press opened no window").toHaveBeenCalledTimes(1);
  expect(reserveSpy).toHaveBeenCalledWith({ kind: "mail", owner: "local" });
  expect(closeSpy, "a menu ran with no menu on screen").not.toHaveBeenCalled();
});
