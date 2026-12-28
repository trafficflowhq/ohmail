import { useCallback, useRef, useState, type RefObject } from "react";
import { Icon, useSaidOnArrival } from "@ohmail/ui/base";
import { TimeField } from "@ohmail/ui/calendar";
import { useText } from "../text/index.js";
import { TimePicker } from "./TimePicker.js";
import "./day-field.css";
import { timeKeys } from "./time-picker-handlers.js";
import { clockValue, DAY_CHOICES, parseTimeInput } from "./time-picker-options.js";

/** A clock as a person types it. Nothing stands in for a time that cannot be read: `clock` is then null. */
export interface Hour {
  readonly text: string;
  /** The time it reads, "08:00". */
  readonly clock: string | null;
  /** It was left with something that is no time. */
  readonly unread: boolean;
  readonly set: (text: string) => void;
  readonly leave: () => void;
  /** The typed field, so a caller may bring focus back to it. */
  readonly inputRef?: RefObject<HTMLInputElement | null>;
}

export function useHour(start: string): Hour {
  const [text, setText] = useState(start);
  const [left, setLeft] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const minutes = parseTimeInput(text);
  const clock = minutes === null ? null : clockValue(minutes);
  const set = useCallback((next: string) => {
    setLeft(false);
    setText(next);
  }, []);
  return {
    text,
    clock,
    unread: left && clock === null,
    inputRef,
    set,
    leave: () => {
      setLeft(true);
      if (clock !== null) setText(clock);
    },
  };
}

/** One line under the hour, said with it: why nothing goes at that time (`refused`), or what will happen. */
export function HourSaid({ id, refused, children }: { id: string; refused?: boolean; children: string }) {
  const held = useSaidOnArrival(Boolean(refused));
  return (
    <p id={id} role="status" className="oh-text cal-hour-said" data-refused={refused ? "" : undefined}>
      {refused ? <Icon name="warn" size={18} /> : null}
      <span aria-hidden={held || undefined}>{children}</span>
    </p>
  );
}

/** The line for a text that is no time. */
export function HourUnread({ id }: { id: string }) {
  const t = useText("dayPicker");
  return (
    <HourSaid id={id} refused>
      {t("badTime")}
    </HourSaid>
  );
}

/** The hour beside a day: typed, stepped by the arrows, or picked from the list an event's times are picked from. */
export function HourField({
  label,
  hour,
  refused,
  describedBy,
}: {
  label: string;
  hour: Hour;
  refused?: boolean;
  describedBy?: string;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  return (
    <>
      <TimeField
        label={label}
        value={hour.text}
        ref={hour.inputRef}
        refused={refused || hour.unread}
        describedBy={describedBy}
        expanded={anchor !== null}
        onChange={hour.set}
        onLeave={hour.leave}
        onPress={(event) => setAnchor(event.currentTarget)}
        onKeyDown={(event) =>
          timeKeys(event, {
            value: hour.text,
            active: anchor !== null,
            show: setAnchor,
            close,
            commit: hour.set,
          })
        }
      />
      {anchor ? (
        <TimePicker
          anchor={anchor}
          value={hour.text}
          choices={DAY_CHOICES}
          label={label}
          onPick={(clock) => {
            hour.set(clock);
            anchor.focus({ preventScroll: true });
            close();
          }}
          onClose={close}
        />
      ) : null}
    </>
  );
}
