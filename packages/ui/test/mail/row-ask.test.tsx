/** @vitest-environment jsdom */
/**
 * A ROW THAT SAYS WHAT THE LETTER ASKS (Action): the words in the preview's place, the date it is due whole at their
 * end, and its quick verbs over line one. And the doorbell in Action's yellow with its place's sign.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Doorbell, Row, type RowProps } from "../../src/mail/index.js";

afterEach(cleanup);

const kassenwerk = { name: "Kassenwerk", address: "billing@kassenwerk.example" };
const base: RowProps = {
  who: "Kassenwerk",
  address: kassenwerk.address,
  people: [kassenwerk],
  subject: "Payment failed: Shop plan, November",
  when: "08:12",
};

describe("a row that asks", () => {
  it("says what to do where the preview stands, with the date it is due kept whole at its end", () => {
    const { container } = render(
      <Row
        {...base}
        preview="We could not charge"
        ask={{ what: "Card declined; update it", due: "by 13 Nov" }}
      />,
    );
    const second = container.querySelector(".oh-row-second")!;
    expect(second.hasAttribute("data-ask")).toBe(true);
    expect(container.querySelector(".oh-row-ask-what")?.textContent).toBe("Card declined; update it");
    expect(container.querySelector(".oh-row-ask-due b")?.textContent).toBe("by 13 Nov");
    expect(second.textContent).not.toContain("We could not charge");
  });

  it("without a date says only what to do", () => {
    const { container } = render(<Row {...base} ask={{ what: "Site deploy failed" }} />);
    expect(container.querySelector(".oh-row-ask-due")).toBeNull();
    expect(container.querySelector(".oh-row-ask-what")?.textContent).toBe("Site deploy failed");
  });

  it("offers each quick verb as its own button over line one, and a press is the verb's, not the row's", () => {
    const onOpen = vi.fn();
    const done = vi.fn();
    const not = vi.fn();
    const { container } = render(
      <Row
        {...base}
        onOpen={onOpen}
        quickAtHead
        quicks={[
          { label: "Done", icon: "check", onPress: done },
          { label: "Not action", icon: "x", onPress: not },
        ]}
      />,
    );
    expect(container.querySelector(".oh-row-quick")?.hasAttribute("data-head")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(screen.getByRole("button", { name: "Not action" }));
    expect([done.mock.calls.length, not.mock.calls.length, onOpen.mock.calls.length]).toEqual([1, 1, 0]);
  });
});

describe("the doorbell with its sign", () => {
  it("leads with the place's sign and, for Action, says so to the page in its own colour", () => {
    const { container } = render(<Doorbell act icon="bolt" count="3" label="3 unread, Action" />);
    const bell = screen.getByRole("button", { name: "3 unread, Action" });
    expect(bell.hasAttribute("data-act")).toBe(true);
    expect(bell.firstElementChild?.classList.contains("oh-icon")).toBe(true);
    expect(container.querySelector(".oh-doorbell-count")?.textContent).toBe("3");
  });
});
