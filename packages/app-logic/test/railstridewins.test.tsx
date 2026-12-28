/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createElement as h } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeymapContext, setRailSummon, setRailZone, useKeymapStore, useZoneNav } from "../src/keys/index.js";

const summoned = vi.fn();
let store: ReturnType<typeof useKeymapStore>;

/** The list surface: zone keys live, no rail drawn. */
function listSurface(): void {
  function Keys() {
    useZoneNav((key) => key);
    return null;
  }
  function Root() {
    const keymap = useKeymapStore();
    store = keymap;
    return h(KeymapContext.Provider, { value: keymap }, h(Keys));
  }
  render(h(Root));
}

/** The drawer as the frame mounts it after a summon: a modal dialog that forwards its keys. */
function mountRail(): {
  readonly ohbox: HTMLButtonElement;
  readonly news: HTMLButtonElement;
  readonly rail: HTMLDivElement;
} {
  const rail = document.createElement("div");
  rail.className = "rail open";
  rail.setAttribute("role", "dialog");
  rail.setAttribute("aria-modal", "true");
  rail.addEventListener("keydown", (event) => {
    event.stopPropagation();
    store.dispatchInModal(event);
  });
  const ohbox = document.createElement("button");
  ohbox.className = "on";
  ohbox.textContent = "Ohbox";
  const news = document.createElement("button");
  news.textContent = "News";
  rail.append(ohbox, news);
  document.body.append(rail);
  return { ohbox, news, rail };
}

function summonWithArrowLeft(): void {
  fireEvent.keyDown(document.body, { key: "ArrowLeft", code: "ArrowLeft" });
}

beforeEach(() => {
  vi.useFakeTimers();
  summoned.mockClear();
  Element.prototype.scrollIntoView = function () {};
  setRailZone({ rail: ".rail", current: ".on", up: ".rail.open", side: false });
  setRailSummon(summoned);
});

afterEach(() => {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  cleanup();
  for (const el of document.querySelectorAll(".rail")) el.remove();
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  setRailSummon(null);
  setRailZone(null);
  vi.useRealTimers();
});

describe("The arrow step beats the delayed initial focus", () => {
  it("a step in the open drawer keeps its focus past the pending walk", () => {
    listSurface();
    summonWithArrowLeft();
    expect(summoned).toHaveBeenCalledTimes(1);
    const { ohbox, news } = mountRail();
    act(() => ohbox.focus());
    fireEvent.keyDown(ohbox, { key: "ArrowDown", code: "ArrowDown" });
    expect(document.activeElement).toBe(news);
    act(() => vi.advanceTimersByTime(240));
    expect(document.activeElement).toBe(news);
  });

  it("without a step the walk still lands on the current button", () => {
    listSurface();
    summonWithArrowLeft();
    expect(summoned).toHaveBeenCalledTimes(1);
    const { ohbox } = mountRail();
    act(() => vi.advanceTimersByTime(16));
    expect(document.activeElement).toBe(ohbox);
  });
});
