/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dock, type DockPlace } from "../../src/mail/Shell/Dock.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Dock fold handoff", () => {
  const places: DockPlace[] = [
    { id: "news", label: "News", icon: "news" },
    { id: "history", label: "History", icon: "news" },
  ];
  /* A hidden button has no accessible name, so the places are found by their data, not their role. */
  const entry = (id: string) => {
    const el = document.querySelector<HTMLElement>(`[data-place="${id}"]`);
    if (!el) throw new Error(`The dock has no place ${id}`);
    return el;
  };
  const more = () => {
    const el = document.querySelector<HTMLElement>("button[data-tip='More']");
    if (!el) throw new Error("The dock has no More");
    return el;
  };

  /* The dock draws its places; the page has no layout, so the nav's height is a mutable room and its content is
     as high as History stands. The observer keeps the fit for us to call again. */
  const setup = () => {
    let fit: (() => void) | undefined;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          fit = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const press = vi.fn();
    render(
      <Dock label="Places" floor={1} upright more={{ label: "More", onPress: press }} places={places} />,
    );
    const nav = screen.getByRole("navigation", { name: "Places" });
    const room = { high: 40 };
    vi.spyOn(nav, "clientHeight", "get").mockImplementation(() => room.high);
    vi.spyOn(nav, "scrollHeight", "get").mockImplementation(() => (entry("history").hidden ? 40 : 80));
    return { fit, press, room };
  };

  it("hands the focus to More when the shorter room hides the focused place", () => {
    const { fit, press } = setup();
    expect(fit).toBeTypeOf("function");
    entry("history").focus();
    act(() => fit?.());
    expect(entry("history").hidden).toBe(true);
    expect(more()).toBe(document.activeElement);
    expect(press).not.toHaveBeenCalled();
  });

  it("leaves the focus where a fit that keeps it stands", () => {
    const { fit, room } = setup();
    expect(fit).toBeTypeOf("function");
    room.high = 80;
    act(() => fit?.());
    expect(entry("history").hidden).toBe(false);
    entry("news").focus();
    room.high = 40;
    act(() => fit?.());
    expect(entry("history").hidden).toBe(true);
    expect(entry("news").hidden).toBe(false);
    expect(entry("news")).toBe(document.activeElement);
  });
});
