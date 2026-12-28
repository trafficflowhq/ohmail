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

function mountRail(): { readonly ohbox: HTMLButtonElement; readonly news: HTMLButtonElement } {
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
  return { ohbox, news };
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

describe("The walk keeps a place the pointer or Tab already reached", () => {
  it("a Tab onto News holds it past the pending walk", () => {
    listSurface();
    summonWithArrowLeft();
    expect(summoned).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(16));
    const { ohbox, news } = mountRail();
    act(() => ohbox.focus());
    fireEvent.keyDown(ohbox, { key: "Tab", code: "Tab" });
    act(() => news.focus());
    act(() => vi.advanceTimersByTime(240));
    expect(document.activeElement).toBe(news);
  });

  it("a pointer down on News holds it past the pending walk", () => {
    listSurface();
    summonWithArrowLeft();
    expect(summoned).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(16));
    const { news } = mountRail();
    fireEvent.pointerDown(news);
    act(() => news.focus());
    act(() => vi.advanceTimersByTime(240));
    expect(document.activeElement).toBe(news);
  });

  it("the opening key still held does not end the walk", () => {
    listSurface();
    summonWithArrowLeft();
    act(() => vi.advanceTimersByTime(16));
    const { ohbox, news } = mountRail();
    fireEvent.keyDown(news, { key: "ArrowLeft", code: "ArrowLeft", repeat: true });
    act(() => vi.advanceTimersByTime(240));
    expect(document.activeElement).toBe(ohbox);
  });

  it("without any input the walk still lands on the current button", () => {
    listSurface();
    summonWithArrowLeft();
    const { ohbox, news } = mountRail();
    act(() => news.focus());
    act(() => vi.advanceTimersByTime(16));
    expect(document.activeElement).toBe(ohbox);
  });
});
