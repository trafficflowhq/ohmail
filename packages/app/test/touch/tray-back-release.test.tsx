/** @vitest-environment jsdom */
import type { PropsWithChildren } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { openLayers, closeTopOverlay } from "@ohmail/ui/base";
import type { RowSides } from "../../src/touch/contract.js";
import { createListTouch } from "../../src/touch/list-touch.js";
import { ListTouchContext, useRowSwipe } from "../../src/touch/use-row-swipe.js";

/*
 * The Ohbox drops the tray during selection: once the row's swipe choices are gone, the tray must go with them.
 * Otherwise an invisible layer stays counted, Back is spent on something nobody sees, and the choices restored
 * later reopen a tray the sender never asked for.
 */

afterEach(cleanup);

const choices = (): RowSides => ({ tray: { label: "Choose", choices: [] } });

const mountedRow = (initial: { sides: RowSides }, store: ReturnType<typeof createListTouch>) =>
  renderHook(({ sides }: { sides: RowSides }) => useRowSwipe("a", sides), {
    initialProps: initial,
    wrapper: ({ children }: PropsWithChildren) => (
      <ListTouchContext.Provider value={store}>{children}</ListTouchContext.Provider>
    ),
  });

describe("the tray when a row's swipe choices disappear", () => {
  it("clears the tray and its layer when the choices vanish", () => {
    const store = createListTouch();
    const { result, rerender } = mountedRow({ sides: choices() }, store);
    act(() => result.current!.tray!.show());
    expect(openLayers(), "an open tray counts one layer").toBe(1);
    rerender({ sides: {} });
    expect(openLayers(), "the vanished choices leave no layer open").toBe(0);
    expect(store.trayOf("a"), "the vanished tray is cleared in the store").toBe(false);
    let back = false;
    act(() => {
      back = closeTopOverlay();
    });
    expect(back, "Back has nothing to close").toBe(false);
    rerender({ sides: choices() });
    expect(result.current!.tray!.open, "the choices restored do not reopen the tray").toBe(false);
  });

  it("keeps the layer while the tray stays, with fresh choices", () => {
    const store = createListTouch();
    const { result, rerender } = mountedRow({ sides: choices() }, store);
    act(() => result.current!.tray!.show());
    rerender({ sides: choices() });
    expect(openLayers(), "one tray, one layer").toBe(1);
    let back = false;
    act(() => {
      back = closeTopOverlay();
    });
    expect(back, "Back closes the tray").toBe(true);
    expect(store.trayOf("a"), "the tray closed under Back").toBe(false);
  });
});
