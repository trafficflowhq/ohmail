/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createElement as h } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KeymapContext,
  leaveRail,
  setRailSummon,
  setRailZone,
  useKeymapStore,
  useZoneNav,
} from "../src/keys/index.js";

const summoned = vi.fn();

/** The list surface: zone keys live, no rail drawn. */
function listSurface(): void {
  function Keys() {
    useZoneNav((key) => key);
    return null;
  }
  function Root() {
    return h(KeymapContext.Provider, { value: useKeymapStore() }, h(Keys));
  }
  render(h(Root));
}

/** The open drawer standing on the page, with the current button and one more. */
function mountRail(): { readonly ohbox: HTMLButtonElement; readonly news: HTMLButtonElement } {
  const rail = document.createElement("div");
  rail.className = "rail open";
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
  // Let go of any rail focus first, so the derived zone resets to "list" for the next case.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  cleanup();
  for (const el of document.querySelectorAll(".rail")) el.remove();
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  setRailSummon(null);
  setRailZone(null);
  vi.useRealTimers();
});

describe("The summon after a cancelled step", () => {
  it("the chosen drawer button keeps focus when the earlier walk was cancelled", () => {
    listSurface();
    summonWithArrowLeft();
    expect(summoned).toHaveBeenCalledTimes(1);
    // No drawer yet, so a retry is pending for the next frame.
    act(() => vi.advanceTimersByTime(16));
    // The person leaves before the drawer mounts; the retry must be cancelled, not just skipped.
    leaveRail();
    const { ohbox, news } = mountRail();
    news.focus();
    act(() => vi.advanceTimersByTime(240));
    // The old walk is gone: focus stays on the chosen button instead of jumping to the current one.
    expect(document.activeElement).toBe(news);
    expect(ohbox).not.toBe(document.activeElement);
  });

  it("an uncancelled summon lands on the current button once the drawer stands", () => {
    listSurface();
    summonWithArrowLeft();
    expect(summoned).toHaveBeenCalledTimes(1);
    const { ohbox } = mountRail();
    act(() => vi.advanceTimersByTime(16));
    expect(document.activeElement).toBe(ohbox);
  });
});
