/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MessageHead } from "../../src/mail/index.js";

afterEach(cleanup);

const stamp = { when: "", full: false, title: "" };

/**
 * A joint letter that gives no names: the sender name field comes out as the list of its addresses, and the
 * spoken name of the button must not say that list twice.
 */
describe("MessageHead sender button on a joint letter", () => {
  it("speaks the address list once when the joint letter gives no names", () => {
    render(
      <MessageHead sender={{ name: "A, B", address: "a@example", displayAddress: "A, B" }} stamp={stamp} />,
    );
    expect(screen.getByRole("button", { name: "A, B" })).toBeTruthy();
  });

  it("says the names first and then the address list when the joint letter names its writers", () => {
    render(
      <MessageHead
        sender={{ name: "North, South", address: "a@example", displayAddress: "A, B" }}
        stamp={stamp}
      />,
    );
    expect(screen.getByRole("button", { name: "North, South A, B" })).toBeTruthy();
  });
});
