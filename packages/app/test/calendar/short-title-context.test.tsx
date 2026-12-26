/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CalendarMenu, useCalendarMenu } from "../../src/calendar/event-menu-trigger.js";
import type { EventClipboard } from "../../src/calendar/use-event-clipboard.js";

const open = vi.fn();
const clipboard = {} as EventClipboard;

function Chip({ hidden }: { hidden: boolean }) {
  const { eventProps } = useCalendarMenu();
  return (
    <button
      className="oh-ev"
      aria-hidden={hidden ? "true" : undefined}
      {...(eventProps<HTMLButtonElement>({ id: "e", state: "plain" }) ?? {})}
    >
      <span className="oh-ev-tt" aria-hidden="true">
        Kiln check
      </span>
    </button>
  );
}

function openMenu(hidden: boolean) {
  return render(
    <CalendarMenu.Provider value={{ open, slot: null, clipboard }}>
      <Chip hidden={hidden} />
    </CalendarMenu.Provider>,
  );
}

afterEach(() => {
  cleanup();
  open.mockClear();
});

it("opens the event menu from the shortened title itself", () => {
  openMenu(false);
  const title = screen.getByText("Kiln check");
  const kept = fireEvent.contextMenu(title, { clientX: 3, clientY: 4 });
  expect(kept).toBe(false);
  expect(open).toHaveBeenCalledTimes(1);
  const target = open.mock.calls[0]![0] as { kind: string; id: string; opener: HTMLElement };
  expect(target.kind).toBe("event");
  expect(target.id).toBe("e");
  expect(target.opener).toBe(title.closest("button"));
});

it("stays shut when the chip itself is hidden from speech", () => {
  openMenu(true);
  const title = screen.getByText("Kiln check");
  const kept = fireEvent.contextMenu(title, { clientX: 3, clientY: 4 });
  expect(kept).toBe(true);
  expect(open).not.toHaveBeenCalled();
});
