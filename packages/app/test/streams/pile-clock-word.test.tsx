/** @vitest-environment jsdom */
import { cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { letter, mountPiles, pilesOf } from "./world.js";

const AT = "2026-12-28T10:35:00Z";
afterEach(cleanup);

it("A parked row's description carries the time shown beside its button, then the read state", () => {
  const letters = [letter("a", { subject: "Invoice", date: AT, sortAt: AT, arrivedAt: AT })];
  mountPiles({ piles: pilesOf({ setAside: letters }), letters, at: "#/parked" });
  const row = document.querySelector(".oh-row") as HTMLElement;
  const button = row.querySelector(".oh-row-open") as HTMLElement;
  expect(button.getAttribute("aria-description")).toContain("at 10:35 · Unread");
  expect(button.getAttribute("aria-label")).toMatch(/: Invoice$/);
});

it("A resurface row's description shows the return time once, then the read state", () => {
  const letters = [letter("a", { subject: "Invoice", date: AT, sortAt: AT, arrivedAt: AT, unread: false })];
  mountPiles({
    piles: pilesOf({ resurface: letters }, "2026-12-29T09:00:00Z"),
    letters,
    at: "#/resurface",
  });
  const row = document.querySelector(".oh-row") as HTMLElement;
  const button = row.querySelector(".oh-row-open") as HTMLElement;
  const description = button.getAttribute("aria-description") ?? "";
  expect(description).toContain(" · Read");
  expect(description).not.toContain("at 10:35");
  const words = row.querySelectorAll("time.oh-row-when");
  expect(words.length).toBe(1);
  expect(words[0].textContent).toBeTruthy();
});
