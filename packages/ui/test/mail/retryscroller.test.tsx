/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RefusalLine } from "@ohmail/ui/base";
import { Sheet } from "@ohmail/ui/mail";

afterEach(cleanup);

/** The refusal's Retry, once the loading line stands where it stood: the keys go to the reading scroller. */
it("keeps the reading column focused when retry gives way to loading", () => {
  const retry = vi.fn();
  const { rerender } = render(
    <Sheet kind="reading" label="Studio">
      <RefusalLine way={{ label: "Retry", onPress: retry }}>Could not load</RefusalLine>
    </Sheet>,
  );
  const wayOn = screen.getByRole("button", { name: "Retry" });
  wayOn.focus();
  fireEvent.click(wayOn);
  expect(retry).toHaveBeenCalledTimes(1);
  const scroller = wayOn.closest<HTMLElement>("[data-reading-scroll]");
  expect(scroller).not.toBeNull();
  rerender(
    <Sheet kind="reading" label="Studio">
      <p role="status">Loading</p>
    </Sheet>,
  );
  expect(document.activeElement).toBe(scroller);
});

/** Where the keys have moved on, nothing is touched. */
it("leaves the keys where the reader moved them", () => {
  const retry = vi.fn();
  const { rerender } = render(
    <Sheet kind="reading" label="Studio">
      <button>Elsewhere</button>
      <RefusalLine way={{ label: "Retry", onPress: retry }}>Could not load</RefusalLine>
    </Sheet>,
  );
  const moved = screen.getByRole("button", { name: "Elsewhere" });
  moved.focus();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(retry).toHaveBeenCalledTimes(1);
  rerender(
    <Sheet kind="reading" label="Studio">
      <button>Elsewhere</button>
      <p role="status">Loading</p>
    </Sheet>,
  );
  expect(document.activeElement).toBe(moved);
});
