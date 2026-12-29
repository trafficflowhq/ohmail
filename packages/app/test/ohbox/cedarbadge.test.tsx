/** @vitest-environment jsdom */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { at, beside, msg, ohbox, type Said } from "./ohbox-world.js";

const said0 = (): Said => ({ marked: [], bulk: [], went: [], pulled: 0, markedAll: [] });
import { wideWindow } from "./setup.js";

beforeEach(wideWindow);
afterEach(cleanup);

/* The tag says the same as the row draws, in the aria-description a screen reader reads. */
const twoRows = () =>
  ohbox(
    {
      newForYou: [
        msg({ id: "a", from: "Ada Lund", subject: "Booking", date: at(10) }),
        msg({ id: "b", from: "Bo Ek", subject: "Ticket", date: at(9) }),
      ],
    },
    {
      side: {
        words: {
          ...beside(said0()).words,
          tag: (m) => (m.id === "a" ? { name: "Travel", hue: 45 } : null),
        },
      },
    },
  );

describe("the row's personal tag in what a screen reader hears", () => {
  it("says the tag after unread on the row that wears it", () => {
    twoRows();
    const tagged = screen.getByRole("button", { name: "Ada Lund: Booking" });
    expect(tagged.getAttribute("aria-description")).toBe("Unread · Travel");
  });

  it("says nothing extra on a row without a tag", () => {
    twoRows();
    const plain = screen.getByRole("button", { name: "Bo Ek: Ticket" });
    expect(plain.getAttribute("aria-description")).toBe("Unread");
  });
});
