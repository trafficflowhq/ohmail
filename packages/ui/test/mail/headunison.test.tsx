/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MessageHead } from "../../src/mail/index.js";

afterEach(cleanup);

const stamp = { when: "", full: false, title: "" };

// One address written two ways: the raw ASCII domain as it arrives, the display form as it is shown.
const raw = `desk@xn--bcher-kva.invalid`;
const display = `desk@bücher.invalid`;

/**
 * A sender whose name field carries only the display address: the visible text must show that address once,
 * and the spoken name must say it once.
 */
describe("MessageHead sender on an international address", () => {
  it("shows the display address once when the sender gives no name", () => {
    const { container } = render(
      <MessageHead sender={{ name: display, address: raw, displayAddress: display }} stamp={stamp} />,
    );
    expect(container.querySelector(".oh-messagehead-who")?.textContent).toBe(display);
    expect(screen.getByRole("button", { name: display })).toBeTruthy();
  });

  it("keeps the name and shows the display address once beside it", () => {
    const { container } = render(
      <MessageHead sender={{ name: "Team", address: raw, displayAddress: display }} stamp={stamp} />,
    );
    const text = container.querySelector(".oh-messagehead-who")?.textContent ?? "";
    expect(text).toContain("Team");
    expect(text.split(display).length).toBe(2);
    expect(screen.getByRole("button", { name: `Team ${display}` })).toBeTruthy();
  });
});
