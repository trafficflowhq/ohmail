/** @vitest-environment jsdom */
/** A stream row dates itself by the reader's rule: a missing header reads the sort instant, a future header reads it too. */
import { cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { letter, mountStream, streamInput, said } from "./world.js";

afterEach(cleanup);

const SORT_AT = "2026-05-01T10:35:00Z";

function whenRow(container: HTMLElement, id: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`.oh-row[data-id='${id}'] .oh-row-when`);
}

it("dates the row by the reader's date: the sort instant without a header, never a future one", () => {
  const { view } = mountStream({
    place: "news",
    input: streamInput(
      [
        letter("a", { date: null, sortAt: SORT_AT }),
        letter("b", { date: "2032-05-01T14:00:00Z", sortAt: SORT_AT }),
        letter("c", { date: "2026-05-01T08:00:00Z", sortAt: SORT_AT }),
      ],
      said(),
    ),
  });
  /* No header: the row shows the sort instant, and its title says the year that instant stands in. */
  const a = whenRow(view.container, "a");
  expect(a?.textContent).toBe("10:35");
  expect(a?.getAttribute("title") ?? "").toContain("2026");
  /* A header later than the sort instant: the reader reads the sort instant, not the future header. */
  const b = whenRow(view.container, "b");
  expect(b?.textContent).toBe("10:35");
  expect(b?.getAttribute("title") ?? "").toContain("2026");
  /* A header at or before the sort instant stays the row's date. */
  const c = whenRow(view.container, "c");
  expect(c?.textContent).toBe("08:00");
  expect(c?.getAttribute("title") ?? "").toContain("2026");
});
