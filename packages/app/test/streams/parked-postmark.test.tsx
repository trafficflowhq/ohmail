/** @vitest-environment jsdom */
import { cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { letter, mountPiles, pilesOf } from "./world.js";

/** Three parked letters: one without a header date, one whose header lies ahead, one true. Each shows its reading instant. */
const SORT = "2026-11-10T10:35:00Z";
const LETTERS = [
  letter("a", { subject: "Alder", date: null, sortAt: SORT, arrivedAt: SORT }),
  letter("b", { subject: "Birch", date: "2030-01-01T12:00:00Z", sortAt: SORT, arrivedAt: SORT }),
  letter("c", { subject: "Cedar", date: "2026-10-02T11:15:00Z", sortAt: SORT, arrivedAt: SORT }),
];
const PILES = pilesOf({ setAside: LETTERS });

afterEach(cleanup);

it("Each parked row shows its reading instant, not a missing date or a header ahead", () => {
  mountPiles({ piles: PILES, letters: LETTERS, at: "#/parked" });
  const times = Array.from(document.querySelectorAll("time.oh-row-when"), (el) => el.textContent);
  expect(times.filter((t) => t === "at 10:35")).toHaveLength(2);
  expect(times.filter((t) => t === "at 11:15")).toHaveLength(1);
});
