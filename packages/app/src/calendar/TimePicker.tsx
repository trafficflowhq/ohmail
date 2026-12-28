import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import "./time-picker.css";

import { useOpenLayer } from "@ohmail/ui/base";
import { popoverHost } from "@ohmail/ui/portal-renderer";
import { cssRect, cssViewport } from "@ohmail/ui/viewport";
import { placeByAnchor } from "@ohmail/ui/place-by-anchor";
import { parseTimeInput, clockValue, cleanTimeQuery, type TimeChoice } from "./time-picker-options.js";

export interface TimePickerProps {
  readonly anchor: HTMLElement;
  /** What is typed: it narrows the list while it is no whole time. */
  readonly value: string;
  readonly choices: readonly TimeChoice[];
  readonly label: string;
  readonly onPick: (value: string) => void;
  readonly onClose: () => void;
}

function matches(minutes: number, query: string, label: string): boolean {
  const text = cleanTimeQuery(query);
  if (!text) return true;
  if (/[ap]m?$/.test(text) || /^\d{3,4}$/.test(text)) return minutes === parseTimeInput(text);
  const twoDigits = /^\d{2}$/.test(text) && parseTimeInput(text) !== null;
  const colon = /^(\d{1,2}):(\d{0,2})$/.exec(twoDigits ? `${text}:` : text);
  if (colon) return clockValue(minutes).startsWith(`${colon[1]!.padStart(2, "0")}:${colon[2]!}`);
  const shown = label.toLowerCase().replace(/\s+/g, "");
  if (shown.includes(text)) return true;
  const digits = text.replace(/[^0-9]/g, "");
  if (!digits) return false;
  const hour = Math.floor(minutes / 60);
  const compact = `${hour}${String(minutes % 60).padStart(2, "0")}`;
  return compact.startsWith(digits) || String(hour).includes(digits);
}

/** The times to pick from, under the field they are typed in, which keeps the keys. */
export function TimePicker({ anchor, value, choices, label, onPick, onClose }: TimePickerProps) {
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useOpenLayer(true, onClose);
  const [style, setStyle] = useState<{ top: number; left: number } | null>(null);
  const current = parseTimeInput(value);
  const query = /^\d{2}:\d{2}$/.test(cleanTimeQuery(value)) ? "" : value;
  const options = useMemo(
    () => choices.filter(({ minutes, label }) => matches(minutes, query, label)),
    [choices, query],
  );
  const active =
    current === null
      ? options[0]
      : options.reduce(
          (near, option) =>
            Math.abs(option.minutes - current) < Math.abs(near.minutes - current) ? option : near,
          options[0]!,
        );
  const activeIndex = active ? options.indexOf(active) : -1;

  useLayoutEffect(() => {
    const view = anchor.ownerDocument.defaultView;
    if (!view) return;
    const update = () => {
      const element = root.current;
      if (!element) return;
      const pos = placeByAnchor(
        cssRect(anchor),
        { width: element.offsetWidth, height: element.offsetHeight },
        cssViewport(view),
      );
      setStyle((prev) => (prev?.top === pos.top && prev.left === pos.left ? prev : pos));
    };
    update();
    view.addEventListener("resize", update);
    view.addEventListener("scroll", update, true);
    return () => {
      view.removeEventListener("resize", update);
      view.removeEventListener("scroll", update, true);
    };
  }, [anchor, options.length]);

  useEffect(() => {
    const document = anchor.ownerDocument;
    let dismissed = false;
    const onAway = (event: Event) => {
      if (dismissed) return;
      const target = event.target as Node;
      if (!root.current?.contains(target) && !anchor.contains(target)) {
        dismissed = true;
        document.removeEventListener("mousedown", onAway);
        document.removeEventListener("focusin", onAway);
        onClose();
      }
    };
    document.addEventListener("mousedown", onAway);
    document.addEventListener("focusin", onAway);
    return () => {
      document.removeEventListener("mousedown", onAway);
      document.removeEventListener("focusin", onAway);
    };
  }, [anchor, onClose]);

  useLayoutEffect(() => {
    const item = list.current?.querySelector<HTMLElement>(`[data-time="${active?.minutes ?? ""}"]`);
    if (item && list.current)
      list.current.scrollTop = item.offsetTop - (list.current.clientHeight - item.offsetHeight) / 2;
  }, [active, activeIndex, options.length, anchor]);

  const body = (
    <div
      ref={root}
      className="calendar-time-picker"
      role="dialog"
      aria-label={label}
      style={style ? { top: style.top, left: style.left } : undefined}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div
        ref={list}
        className="calendar-time-picker-list"
        role={options.length ? "listbox" : undefined}
        aria-label={options.length ? label : undefined}
      >
        {options.length ? (
          options.map(({ minutes, label: words, note }) => {
            const selected = minutes === current;
            return (
              <button
                key={minutes}
                type="button"
                role="option"
                aria-selected={selected}
                data-time={minutes}
                tabIndex={-1}
                className="oh-control oh-menu-item calendar-time-picker-option"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onPick(clockValue(minutes))}
              >
                <span>{words}</span>
                {note && <small className="calendar-time-picker-option-suffix"> · {note}</small>}
              </button>
            );
          })
        ) : (
          <p className="calendar-time-picker-empty">{value}</p>
        )}
      </div>
    </div>
  );
  /* Into the modal that holds the field, as Menu does, so the choices stay in the modal's walk; else the page. */
  return createPortal(body, popoverHost(anchor)!);
}
