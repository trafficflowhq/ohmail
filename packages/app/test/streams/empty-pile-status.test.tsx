/** @vitest-environment jsdom */
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { letter } from "../reader/support/fake-mail.js";
import { mountPiles, pilesOf } from "./world.js";

afterEach(() => cleanup());

describe("an empty pile says so once, as a status", () => {
  it.each([
    ["#/later", "Nothing to answer later"],
    ["#/parked", "Nothing parked"],
    ["#/resurface", "Nothing set to come back"],
  ])("the pile at %s holds one status label reading %s", (at, words) => {
    const { view } = mountPiles({ at, piles: pilesOf({}), letters: [] });
    const labels = view.container.querySelectorAll(".oh-empty-label[role=status]");
    expect(labels).toHaveLength(1);
    expect(labels[0].textContent).toContain(words);
  });

  it("a pile holding a letter draws no status label", () => {
    const letters = [letter("p1", { subject: "Lease" })];
    const { view } = mountPiles({ at: "#/parked", piles: pilesOf({ setAside: letters }), letters });
    expect(view.container.querySelectorAll(".oh-empty-label")).toHaveLength(0);
  });
});
