import { useCallback, useRef, useState, type ReactNode, type RefObject } from "react";
import { dayShort, yearOf } from "@ohmail/app-logic/calendar";
import { Button, Slot, useOpenLayer } from "@ohmail/ui/base";
import { useLocale } from "../text/index.js";
import { MonthPicker, type MonthPickerProps } from "./MonthPicker.js";
import "./day-field.css";

/**
 * A day in a card or a form: its word, and the month right under it once pressed, in the same card. A pick, Escape and
 * Back put the month away and give the keys back to the word. Where the month stands from the start (`standing`), it
 * stays, and a press on the word puts the keys on its day.
 */
export function DayField({
  label,
  drawn,
  empty = label,
  clear,
  standing,
  beside,
  slot: given,
  value,
  onPick,
  ...month
}: MonthPickerProps & {
  label: string;
  /** The label stands on the line too, where the word alone would not say which day it is. */
  drawn?: boolean;
  /** What stands where no day is set. */
  empty?: string;
  /** Names the way to take a set day off again. */
  clear?: { label: string; onPress: () => void };
  standing?: boolean;
  /** What belongs to the day on the same line: its hour. */
  beside?: ReactNode;
  slot?: RefObject<HTMLButtonElement | null>;
}) {
  const locale = useLocale();
  const own = useRef<HTMLButtonElement>(null);
  const slot = given ?? own;
  const [open, setOpen] = useState(false);
  const close = useCallback(() => {
    setOpen(false);
    slot.current?.focus({ preventScroll: true });
  }, [slot]);
  useOpenLayer(open, close);
  return (
    <div className="cal-dayfield" data-drawn={drawn ? "" : undefined}>
      <div className="cal-dayfield-line">
        {drawn ? (
          <span className="cal-dayfield-label" aria-hidden="true">
            {label}
          </span>
        ) : null}
        <Slot
          ref={slot}
          kind={value === null ? "none" : undefined}
          label={label}
          description={value === null ? undefined : dayShort(value, locale, yearOf(month.today))}
          popup={null}
          expanded={open || standing === true}
          onPress={() => (open ? close() : setOpen(true))}
        >
          {value === null ? empty : dayShort(value, locale, yearOf(month.today))}
        </Slot>
        {value !== null && clear ? (
          <Button
            kind="quiet"
            size="s"
            icon="x"
            label={`${label}: ${clear.label}`}
            tip={clear.label}
            onPress={(event) => {
              /* The button leaves the page: give the keys to the day's word, keeping a caller's own move. */
              const button = event.currentTarget;
              clear.onPress();
              if (button.ownerDocument.activeElement === button) slot.current?.focus({ preventScroll: true });
            }}
          />
        ) : null}
        {beside}
      </div>
      {open || standing ? (
        <MonthPicker
          key={String(open)}
          {...month}
          takesKeys={open}
          value={value}
          onPick={(day) => {
            onPick(day);
            close();
          }}
        />
      ) : null}
    </div>
  );
}
