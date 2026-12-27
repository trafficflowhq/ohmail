/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { FoundEventRow } from "@ohmail/ui/calendar";

afterEach(cleanup);

const addPress = vi.fn();
const dismissPress = vi.fn();

describe("a found appointment, offered then added", () => {
  it("keeps the place on the Show button when the row turns from offer to added", () => {
    const { rerender } = render(
      <FoundEventRow
        when="10:00"
        title="Train"
        add={{ label: "Add", onPress: addPress }}
        dismiss={{ label: "Dismiss", onPress: dismissPress }}
      />,
    );
    const add = screen.getByRole("button", { name: "Add" });
    add.focus();
    expect(document.activeElement).toBe(add);

    rerender(<FoundEventRow when="10:00" title="Train" on={{ tone: 243, show: { label: "Show" } }} />);
    const show = screen.getByRole("button", { name: "Show" });
    expect(document.activeElement).toBe(show);
  });

  it("leaves a persistent After button alone when the row changes under it", () => {
    const { rerender } = render(
      <>
        <FoundEventRow
          when="10:00"
          title="Train"
          add={{ label: "Add", onPress: addPress }}
          dismiss={{ label: "Dismiss", onPress: dismissPress }}
        />
        <button type="button">After</button>
      </>,
    );
    screen.getByRole("button", { name: "Add" }).focus();
    const after = screen.getByRole("button", { name: "After" });
    after.focus();
    expect(document.activeElement).toBe(after);

    rerender(
      <>
        <FoundEventRow when="10:00" title="Train" on={{ tone: 243, show: { label: "Show" } }} />
        <button type="button">After</button>
      </>,
    );
    expect(document.activeElement).toBe(after);
  });
});
