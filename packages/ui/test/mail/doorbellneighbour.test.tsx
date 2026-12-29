/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Doorbell, ListHead } from "../../src/mail/index.js";

/* A head whose tools stand in the aside: Action's circle while letters wait, a tool the page hides, and Pull new mail. */
const tools = (showBell: boolean) => (
  <>
    {showBell ? <Doorbell act icon="bolt" count="1" label="Action" onPress={() => {}} /> : null}
    <button type="button" hidden>
      Off-screen tool
    </button>
    <button type="button">Pull new mail</button>
  </>
);

afterEach(cleanup);

describe("ListHead, the focus kept when the last unread action clears", () => {
  it("lands the focus on Pull new mail when Action's circle is gone", () => {
    const { rerender } = render(<ListHead title="Ohbox" aside={tools(true)} />);
    screen.getByRole("button", { name: "Action" }).focus();
    rerender(<ListHead title="Ohbox" aside={tools(false)} />);

    expect(screen.getByRole("button", { name: "Pull new mail" })).toBe(document.activeElement);
  });

  it("leaves the focus where the person moved it, on a control outside the head", () => {
    const { rerender } = render(
      <>
        <button type="button">Elsewhere</button>
        <ListHead title="Ohbox" aside={tools(true)} />
      </>,
    );
    screen.getByRole("button", { name: "Action" }).focus();
    screen.getByRole("button", { name: "Elsewhere" }).focus();
    rerender(
      <>
        <button type="button">Elsewhere</button>
        <ListHead title="Ohbox" aside={tools(false)} />
      </>,
    );

    expect(screen.getByRole("button", { name: "Elsewhere" })).toBe(document.activeElement);
  });
});
