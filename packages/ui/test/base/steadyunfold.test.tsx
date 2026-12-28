/** @vitest-environment jsdom */
/**
 * One Enter and its first repeat must not undo the first press: the held Enter is cancelled before the
 * browser activates the control again, so the quoted mail stays open and the calendar switches stay put.
 */
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LetterHistoryHandle } from "../../src/mail/Reading/LetterHistory.js";
import { CalendarRow } from "../../src/calendar/Shell/CalendarRow.js";

afterEach(cleanup);

function HistoryHost({ record }: { record: (next: boolean) => void }) {
  const [on, setOn] = useState(false);
  return (
    <LetterHistoryHandle
      label="History"
      open={on}
      onPress={() => {
        record(!on);
        setOn(!on);
      }}
    />
  );
}

function RowHost({ record, layer }: { record: (next: boolean) => void; layer: boolean }) {
  const [shown, setShown] = useState(false);
  return (
    <CalendarRow
      name="Work"
      tone="neutral"
      switchLabel="Show"
      shown={shown}
      layerIcon={layer ? "frommail" : undefined}
      onToggle={(next) => {
        record(next);
        setShown(next);
      }}
    />
  );
}

it.each([
  { name: "the history handle", history: true, layer: false },
  { name: "the calendar square", history: false, layer: false },
  { name: "the whole mail layer row", history: false, layer: true },
])("$name keeps a held Enter from undoing it", ({ history, layer }) => {
  const pressed: boolean[] = [];
  const record = (next: boolean): void => {
    pressed.push(next);
  };
  render(history ? <HistoryHost record={record} /> : <RowHost record={record} layer={layer} />);
  const btn = screen.getByRole(history ? "button" : "switch", { name: history ? "History" : "Show" });
  btn.focus();
  const fresh = fireEvent.keyDown(btn, { key: "Enter", cancelable: true });
  expect(fresh).toBe(true);
  if (fresh) fireEvent.click(btn);
  const repeat = fireEvent.keyDown(btn, { key: "Enter", repeat: true, cancelable: true });
  expect(repeat).toBe(false);
  if (repeat) fireEvent.click(btn);
  expect(pressed).toEqual([true]);
  const state = btn.getAttribute(history ? "aria-expanded" : "aria-checked");
  expect(state).toBe("true");
  const again = fireEvent.keyDown(btn, { key: "Enter", cancelable: true });
  expect(again).toBe(true);
  if (again) fireEvent.click(btn);
  expect(pressed).toEqual([true, false]);
  expect(fireEvent.keyDown(btn, { key: " ", repeat: true, cancelable: true })).toBe(true);
});
