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
      <span className="oh-ev-sign" aria-hidden="true">
        <svg width="16" height="16">
          <path d="M0 0" />
        </svg>
      </span>
      <span className="oh-cal-wait" aria-hidden="true" />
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

it("opens the event menu from the repeat sign and the waiting mark of a visible chip", () => {
  const { container } = openMenu(false);
  const chip = container.querySelector("button.oh-ev") as HTMLElement;
  const sign = chip.querySelector("svg path") as Element;
  const wait = chip.querySelector(".oh-cal-wait") as HTMLElement;
  const keptSign = fireEvent.contextMenu(sign, { clientX: 3, clientY: 4 });
  expect(keptSign).toBe(false);
  const keptWait = fireEvent.contextMenu(wait, { clientX: 3, clientY: 4 });
  expect(keptWait).toBe(false);
  expect(open).toHaveBeenCalledTimes(2);
  for (const [target] of open.mock.calls) {
    const call = target as { kind: string; id: string; opener: HTMLElement };
    expect(call.kind).toBe("event");
    expect(call.id).toBe("e");
    expect(call.opener).toBe(chip);
  }
});

it("stays shut when the chip carries the marks but the chip itself is hidden from speech", () => {
  const { container } = openMenu(true);
  const sign = container.querySelector("svg path") as Element;
  const kept = fireEvent.contextMenu(sign, { clientX: 3, clientY: 4 });
  expect(kept).toBe(true);
  expect(open).not.toHaveBeenCalled();
});
