/** @vitest-environment jsdom */
/** A letter without a subject is named by its sender alone: no colon with nothing after it. */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { at, msg, ohbox } from "./ohbox-world.js";
import { wideWindow } from "./setup.js";

beforeEach(wideWindow);
afterEach(cleanup);

describe("the row of a letter with no subject", () => {
  it("is named by its sender alone, not by a colon with nothing after it", () => {
    ohbox({
      newForYou: [msg({ id: "a", from: "Bo Ek", subject: "", date: at(10) })],
      previouslySeen: [msg({ id: "r", from: "Ada Lund", subject: "Kiln is fixed", date: at(6) })],
    });
    const fresh = screen.getByRole("button", { name: /^Bo Ek/ });
    expect(fresh.getAttribute("aria-label")).toBe("Bo Ek");
  });

  it("keeps naming a row that has a subject sender and subject", () => {
    ohbox({
      previouslySeen: [
        msg({ id: "r", from: "Ada Lund", subject: "Kiln is fixed", unread: false, date: at(6) }),
      ],
    });
    expect(screen.getByRole("button", { name: "Ada Lund: Kiln is fixed" })).toBeDefined();
  });
});
