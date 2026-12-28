/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AgendaRow } from "../../src/calendar/Grids/AgendaRow.js";
import type { ReactNode } from "react";

afterEach(cleanup);

function withTail(tail: ReactNode, onOpen: () => void) {
  return (
    <AgendaRow
      mark={{ kind: "calendar", tone: 243 }}
      title="Lunch"
      time="12:00"
      open
      onOpen={onOpen}
      tail={tail}
    />
  );
}

describe("the invitation row keeps the keyboard when its answers go", () => {
  it("lands focus on the row when the whole tail leaves under it", () => {
    const onOpen = vi.fn();
    const { rerender } = render(withTail(<button>Yes</button>, onOpen));
    screen.getByRole("button", { name: "Yes" }).focus();
    rerender(withTail(undefined, onOpen));
    expect(screen.getByRole("button", { name: /Lunch/ })).toBe(document.activeElement);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("moves a keyed control to its differently keyed replacement", () => {
    const { rerender } = render(withTail(<button key="add">Add</button>, vi.fn()));
    screen.getByRole("button", { name: "Add" }).focus();
    rerender(withTail(<button key="show">Show</button>, vi.fn()));
    expect(screen.getByRole("button", { name: "Show" })).toBe(document.activeElement);
  });

  it("leaves a control outside the row focused when the tail goes", () => {
    const { rerender } = render(
      <>
        <button>Elsewhere</button>
        {withTail(<button>Yes</button>, vi.fn())}
      </>,
    );
    screen.getByRole("button", { name: "Elsewhere" }).focus();
    rerender(
      <>
        <button>Elsewhere</button>
        {withTail(undefined, vi.fn())}
      </>,
    );
    expect(screen.getByRole("button", { name: "Elsewhere" })).toBe(document.activeElement);
  });
});
