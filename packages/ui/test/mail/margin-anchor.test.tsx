/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sheet, TextNotKept } from "../../src/mail/index.js";

afterEach(cleanup);

function scroller() {
  const el = document.querySelector("[data-reading-scroll]");
  expect(el).not.toBeNull();
  return el as HTMLElement;
}

function keptToLoaded(onPress: () => void, sibling?: ReactElement) {
  const kept = (
    <Sheet kind="reading">
      {sibling}
      <TextNotKept kind="kept" label="On server" more={{ label: "Storage", onPress }} />
    </Sheet>
  );
  const loaded = (
    <Sheet kind="reading">
      {sibling}
      <TextNotKept kind="loaded" line="Loaded" more={{ label: "Storage", onPress }} />
    </Sheet>
  );
  return { kept, loaded };
}

describe("the Storage button of a kept or loaded notice", () => {
  it("keeps the keyboard in the letter when the kept notice becomes the loaded line", () => {
    const toStorage = vi.fn();
    const { kept, loaded } = keptToLoaded(toStorage);
    const { rerender } = render(kept);
    const storage = screen.getByRole("button", { name: "Storage" });
    storage.focus();
    rerender(loaded);
    expect(document.activeElement).toBe(scroller());
    expect(toStorage).not.toHaveBeenCalled();
  });

  it("keeps the keyboard in the letter when the loaded line becomes a fine line", () => {
    const toStorage = vi.fn();
    const { rerender } = render(
      <Sheet kind="reading">
        <TextNotKept kind="loaded" line="Loaded" more={{ label: "Storage", onPress: toStorage }} />
      </Sheet>,
    );
    const storage = screen.getByRole("button", { name: "Storage" });
    storage.focus();
    rerender(
      <Sheet kind="reading">
        <TextNotKept kind="fine" line="Ready" />
      </Sheet>,
    );
    expect(document.activeElement).toBe(scroller());
    expect(toStorage).not.toHaveBeenCalled();
  });

  it("leaves the keys where they are when the keyboard has moved on", () => {
    const toStorage = vi.fn();
    const { kept, loaded } = keptToLoaded(toStorage, <button>Elsewhere</button>);
    const { rerender } = render(kept);
    const moved = screen.getByRole("button", { name: "Elsewhere" });
    moved.focus();
    rerender(loaded);
    expect(document.activeElement).toBe(moved);
  });

  it("fires the Storage press when the button is clicked", () => {
    const toStorage = vi.fn();
    const { kept } = keptToLoaded(toStorage);
    render(kept);
    fireEvent.click(screen.getByRole("button", { name: "Storage" }));
    expect(toStorage).toHaveBeenCalledTimes(1);
  });
});
