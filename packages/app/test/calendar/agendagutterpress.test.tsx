/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CalendarMenu, useCalendarMenu } from "../../src/calendar/event-menu-trigger.js";
import type { EventClipboard } from "../../src/calendar/use-event-clipboard.js";

const open = vi.fn();
const clipboard = {} as EventClipboard;

function Row({ resize }: { resize?: boolean }) {
  const { eventProps } = useCalendarMenu();
  return (
    <div
      className="oh-erow"
      {...(eventProps<HTMLDivElement>({ id: "e", state: "plain" }, "2026-12-28") ?? {})}
    >
      <span className="oh-erow-mark">
        <span className="oh-csq" aria-hidden="true" />
      </span>
      {resize ? <span className="oh-grip" aria-hidden="true" data-cal-resize="start" /> : null}
      <span className="oh-erow-title">
        <span className="oh-cal-wait" aria-hidden="true" />
      </span>
    </div>
  );
}

function renderRow(resize?: boolean) {
  return render(
    <CalendarMenu.Provider value={{ open, slot: null, clipboard }}>
      <Row resize={resize} />
    </CalendarMenu.Provider>,
  );
}

afterEach(() => {
  cleanup();
  open.mockClear();
  open.mockReset();
});

it("opens the event menu from the calendar square and the waiting dot of a row", () => {
  const { container } = renderRow();
  const row = container.querySelector("div.oh-erow") as HTMLElement;
  const square = container.querySelector("span.oh-csq") as HTMLElement;
  const wait = container.querySelector(".oh-cal-wait") as HTMLElement;
  const keptSquare = fireEvent.contextMenu(square, { clientX: 3, clientY: 4 });
  expect(keptSquare).toBe(false);
  const keptWait = fireEvent.contextMenu(wait, { clientX: 3, clientY: 4 });
  expect(keptWait).toBe(false);
  expect(open).toHaveBeenCalledTimes(2);
  for (const [target] of open.mock.calls) {
    const call = target as { kind: string; id: string; day: string; opener: HTMLElement };
    expect(call.kind).toBe("event");
    expect(call.id).toBe("e");
    expect(call.day).toBe("2026-12-28");
    expect(call.opener).toBe(row);
  }
});

it("stays shut on a resize grip inside the row", () => {
  const { container } = renderRow(true);
  const grip = container.querySelector("[data-cal-resize]") as HTMLElement;
  const kept = fireEvent.contextMenu(grip, { clientX: 3, clientY: 4 });
  expect(kept).toBe(true);
  expect(open).not.toHaveBeenCalled();
});
