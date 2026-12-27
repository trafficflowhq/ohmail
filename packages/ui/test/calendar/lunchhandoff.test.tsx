/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AgendaRow } from "@ohmail/ui/calendar";

afterEach(cleanup);

function AddControl({ onPress }: { onPress: () => void }) {
  return (
    <button type="button" onClick={onPress}>
      Add
    </button>
  );
}

function ShowControl() {
  return <button type="button">Show</button>;
}

const rowOf = (tail: React.ReactNode, onOpen: () => void) => (
  <AgendaRow
    mark={{ kind: "found" }}
    title="Lunch time"
    time="12:00"
    second="From mail"
    tail={tail}
    onOpen={onOpen}
  />
);

describe("the row's controls keep the keyboard place when one takes the place of another", () => {
  it("leaves the focus on the Show that stands where Add stood", () => {
    const onOpen = vi.fn();
    const { rerender } = render(rowOf(<AddControl onPress={onOpen} />, onOpen));
    screen.getByRole("button", { name: "Add" }).focus();
    expect(document.activeElement?.textContent).toBe("Add");
    rerender(
      <AgendaRow
        mark={{ kind: "calendar", tone: 243 }}
        title="Lunch time"
        time="12:00"
        second="From mail"
        tail={<ShowControl />}
      />,
    );
    expect(document.activeElement?.textContent).toBe("Show");
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("keeps the place where focus went outside the row", () => {
    const onOpen = vi.fn();
    const outside = vi.fn();
    const { rerender } = render(
      <>
        {rowOf(<AddControl onPress={onOpen} />, onOpen)}
        <button type="button" onClick={outside}>
          Elsewhere
        </button>
      </>,
    );
    screen.getByRole("button", { name: "Add" }).focus();
    screen.getByRole("button", { name: "Elsewhere" }).focus();
    expect(document.activeElement?.textContent).toBe("Elsewhere");
    rerender(
      <>
        {rowOf(<ShowControl />, onOpen)}
        <button type="button" onClick={outside}>
          Elsewhere
        </button>
      </>,
    );
    expect(document.activeElement?.textContent).toBe("Elsewhere");
    expect(onOpen).not.toHaveBeenCalled();
    expect(outside).not.toHaveBeenCalled();
  });
});
