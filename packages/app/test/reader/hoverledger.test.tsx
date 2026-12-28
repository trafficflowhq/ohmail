/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { usePillGroups } from "../../src/reader/actions/use-pill-groups.js";

const hover = (target: Element, currentTarget: Element, x: number) =>
  ({ target, currentTarget, clientX: x, clientY: 0 }) as unknown as ReactMouseEvent<HTMLDivElement>;

afterEach(() => {
  document.body.replaceChildren();
});

it("keeps tracking the pointer when one of two bars goes away", () => {
  const firstBar = document.createElement("div");
  const secondBar = document.createElement("div");
  document.body.append(firstBar, secondBar);
  const firstMenus = {
    stop: { current: firstBar },
    menu: null,
    setMenu: vi.fn(),
    anchor: { current: null },
  };
  const secondMenus = {
    stop: { current: secondBar },
    menu: null,
    setMenu: vi.fn(),
    anchor: { current: null },
  };
  const first = renderHook(() => usePillGroups(true, false, firstMenus));
  const second = renderHook(() => usePillGroups(true, false, secondMenus));

  firstBar.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 1 }));
  first.unmount();
  secondBar.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 9 }));

  const later = document.createElement("button");
  later.dataset.circle = "";
  later.dataset.id = "later";
  secondBar.append(later);

  second.result.current.onMouseOver?.(hover(later, secondBar, 9));
  expect(secondMenus.setMenu).not.toHaveBeenCalled();

  second.result.current.onMouseOver?.(hover(later, secondBar, 10));
  expect(secondMenus.setMenu).toHaveBeenCalledTimes(1);
  expect(secondMenus.setMenu).toHaveBeenCalledWith("later");

  second.unmount();
});
