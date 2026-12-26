/** @vitest-environment jsdom */
import type { PropsWithChildren } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { openLayers } from "@ohmail/ui/base";
import type { RowSides } from "../../src/touch/contract.js";
import { createListTouch } from "../../src/touch/list-touch.js";
import { ListTouchContext, useRowSwipe } from "../../src/touch/use-row-swipe.js";

/*
 * The Ohbox keys the row by conversation and the swipe by openTarget.id: a row can change its target between
 * renders. Opening a and rerendering as b must leave a's tray closed in the store, so returning to a does not
 * reopen a tray nobody swiped for. A row leaving never clears another row's tray.
 */

afterEach(cleanup);

const choices = (): RowSides => ({ tray: { label: "Choose", choices: [] } });

const mountedRow = (initial: { id: string; sides: RowSides }, store: ReturnType<typeof createListTouch>) =>
  renderHook(({ id, sides }: { id: string; sides: RowSides }) => useRowSwipe(id, sides), {
    initialProps: initial,
    wrapper: ({ children }: PropsWithChildren) => (
      <ListTouchContext.Provider value={store}>{children}</ListTouchContext.Provider>
    ),
  });

describe("the tray when a row changes its target", () => {
  it("closes the old target's tray when the row rerenders as another", () => {
    const store = createListTouch();
    const { result, rerender, unmount } = mountedRow({ id: "a", sides: choices() }, store);
    act(() => result.current!.tray!.show());
    expect(store.trayOf("a"), "the tray stands on a").toBe(true);
    rerender({ id: "b", sides: choices() });
    expect(store.trayOf("a"), "the old target's tray is cleared").toBe(false);
    rerender({ id: "a", sides: choices() });
    expect(result.current!.tray!.open, "returning to a does not reopen the tray").toBe(false);
    expect(openLayers(), "no layer stays counted").toBe(0);
    unmount();
  });

  it("clears its own tray when it leaves, never another row's", () => {
    const store = createListTouch();
    const { result, rerender, unmount } = mountedRow({ id: "a", sides: choices() }, store);
    act(() => result.current!.tray!.show());
    rerender({ id: "a", sides: choices() });
    expect(store.trayOf("a"), "fresh choices keep the tray open").toBe(true);
    act(() => store.showTray("b"));
    expect(store.trayOf("b"), "b's tray stands").toBe(true);
    unmount();
    expect(store.trayOf("b"), "a leaving never clears b's tray").toBe(true);
    cleanup();
  });
});
