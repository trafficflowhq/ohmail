/** @vitest-environment jsdom */
/**
 * A warning status appended to a form that already stands: the words are kept from a screen reader
 * until the region has stood for two frames; words that change while it stands are exposed at once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { EventForm, type EventFormRow } from "@ohmail/ui/calendar";

const queued = new Map<number, FrameRequestCallback>();
let nextHandle = 0;

/** Runs the one queued frame, as the browser would hand it a numeric time. */
function oneFrame(): void {
  const first = queued.keys().next();
  if (first.done) throw new Error("no frame is queued");
  const run = queued.get(first.value);
  queued.delete(first.value);
  act(() => run?.(16));
}

function withStatus(text?: string): EventFormRow[] {
  const rows: EventFormRow[] = [{ id: "place", items: [{ kind: "text", label: "Place", value: "Hall" }] }];
  if (text !== undefined) rows.push({ id: "warn", items: [{ kind: "status", text }] });
  return rows;
}

describe("a warning status arriving inside a standing form", () => {
  beforeEach(() => {
    queued.clear();
    nextHandle = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      nextHandle += 1;
      queued.set(nextHandle, cb);
      return nextHandle;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      queued.delete(id);
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("holds the arriving status's words for two frames, then gives them", () => {
    const view = render(<EventForm rows={withStatus()} />);
    expect(screen.getByRole("textbox", { name: "Place" })).toBeTruthy();

    view.rerender(<EventForm rows={withStatus("Place suggestions are unavailable.")} />);
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Place suggestions are unavailable.");
    const say = status.firstElementChild as HTMLElement;
    expect(say.getAttribute("aria-hidden")).toBe("true");

    oneFrame();
    expect(status.getAttribute("aria-hidden")).toBeNull();
    expect(say.getAttribute("aria-hidden")).toBe("true");

    oneFrame();
    expect(say.hasAttribute("aria-hidden")).toBe(false);
  });

  it("exposes changed words at once while the field keeps its value", () => {
    const view = render(<EventForm rows={withStatus("Place suggestions are unavailable.")} />);
    oneFrame();
    oneFrame();

    view.rerender(<EventForm rows={withStatus("Try again")} />);
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Try again");
    const say = status.firstElementChild as HTMLElement;
    expect(say.hasAttribute("aria-hidden")).toBe(false);

    const field = screen.getByRole("textbox", { name: "Place" }) as HTMLInputElement;
    expect(field.value).toBe("Hall");
  });
});
