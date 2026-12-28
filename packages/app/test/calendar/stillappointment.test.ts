/** @vitest-environment jsdom */
/** A closing draft fades in place when reduced motion is asked for, and travels otherwise. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeEventDraft } from "../../src/calendar/event-save-motion.js";

let view: HTMLDivElement;
let card: HTMLDivElement;
let chip: HTMLDivElement;
let seen: Keyframe[][];
let originalAnimate: PropertyDescriptor | undefined;

function matchMediaStub(reduce: boolean) {
  return (query: string) => ({
    matches: reduce && query === "(prefers-reduced-motion: reduce)",
    media: query,
  });
}

beforeEach(() => {
  document.documentElement.dataset.rm = "";
  seen = [];
  view = document.createElement("div");
  view.className = "cal-body-view";
  card = document.createElement("div");
  chip = document.createElement("div");
  chip.dataset.record = "e";
  view.append(card, chip);
  document.body.append(view);
  card.style.setProperty("--d-out", "150ms");
  card.style.setProperty("--d-reduced", "150ms");
  card.getBoundingClientRect = () => new DOMRect(0, 0, 400, 400);
  chip.getBoundingClientRect = () => new DOMRect(300, 100, 100, 60);
  originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    writable: true,
    value: (frames: Keyframe[]) => {
      seen.push(frames);
      return {};
    },
  });
});

afterEach(() => {
  if (originalAnimate) Object.defineProperty(HTMLElement.prototype, "animate", originalAnimate);
  else delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate;
  vi.unstubAllGlobals();
  document.querySelectorAll("[data-still]").forEach((copy) => copy.remove());
  view.remove();
});

describe("a closing draft and reduced motion", () => {
  it("stays in place when the system asks for less motion", () => {
    vi.stubGlobal("matchMedia", matchMediaStub(true));
    closeEventDraft(card, "e");
    expect(seen[0]?.[1]).toEqual({ opacity: 0, transform: "none" });
  });

  it("stays in place under a stamped reduce flag on its ancestor", () => {
    vi.stubGlobal("matchMedia", matchMediaStub(false));
    view.dataset.rm = "1";
    closeEventDraft(card, "e");
    expect(seen[0]?.[1]).toEqual({ opacity: 0, transform: "none" });
  });

  it("travels to the calendar slot when nothing asks for less motion", () => {
    vi.stubGlobal("matchMedia", matchMediaStub(false));
    closeEventDraft(card, "e");
    expect(seen[0]?.[1]).toEqual({
      opacity: 0,
      transform: "translate(300px, 100px) scale(0.25, 0.15)",
    });
  });
});
