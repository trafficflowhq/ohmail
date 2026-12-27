/** @vitest-environment jsdom */
import { act, cleanup, screen } from "@testing-library/react";
import type { KeyboardEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountOvers, press } from "./over-world.js";
import { useShortcutsMenu } from "../../src/keys/ShortcutsMenuItem.js";

/**
 * A repeated opening question mark must do nothing wherever it lands: not reopen the closed help sheet,
 * not close the menu the shortcut item watches. Only a fresh press acts.
 */
const sheet = () => screen.queryByRole("dialog", { name: /Keyboard shortcuts/ });

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => cleanup());

describe("a repeated shortcut key returns without acting", () => {
  it("does not reopen the help sheet after Escape while the key repeats", () => {
    mountOvers(() => null);
    act(() => press("?"));
    expect(sheet()).not.toBeNull();
    const close = screen.getByRole("button", { name: "Close" });
    act(() => press("Escape", {}, close));
    expect(sheet()).toBeNull();
    act(() => press("?", { repeat: true, shiftKey: true }));
    expect(sheet()).toBeNull();
    act(() => press("?"));
    expect(sheet()).not.toBeNull();
  });

  it("does not close the menu on a repeated question mark over the shortcut item", () => {
    const closeSpy = vi.fn();
    function Watcher() {
      const { onKey } = useShortcutsMenu(closeSpy);
      const handle = (event: KeyboardEvent<HTMLDivElement>) => {
        event.stopPropagation();
        onKey?.(event);
      };
      return <div data-testid="watcher" onKeyDown={handle} />;
    }
    mountOvers(() => <Watcher />);
    const watcher = screen.getByTestId("watcher");
    act(() => press("?", { repeat: true, shiftKey: true }, watcher));
    expect(closeSpy).toHaveBeenCalledTimes(0);
    expect(sheet()).toBeNull();
    act(() => press("?", {}, watcher));
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(sheet()).not.toBeNull();
  });
});
