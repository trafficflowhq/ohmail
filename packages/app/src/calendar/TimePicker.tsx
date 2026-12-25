import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import "./time-picker.css";

import { useOpenLayer } from "@ohmail/ui/base";
import { cssRect, cssViewport } from "@ohmail/ui/viewport";
import { placeDatePicker } from "@ohmail/ui/date-picker-view";
import { useText } from "../text/index.js";
import type { EventDraft } from "./event-draft.js";
import { parseTimeInput, clockValue, pickerChoices } from "./time-picker-options.js";

export interface TimePickerProps {
  readonly anchor: HTMLElement;
  readonly value: string;
  readonly end?: boolean;
  readonly draft: EventDraft;
  readonly zone: string;
  readonly locale: string;
  readonly label: string;
  readonly onPick: (value: string) => void;
  readonly onClose: () => void;
}

function matches(minutes: number, query: string, label: string): boolean {
  const text = query.trim().toLowerCase().replace(/\s+/g, "");
  if (!text) return true;
  if (/[ap]m?$/.test(text) || /^\d{3,4}$/.test(text) || /^\d{1,2}:\d{2}$/.test(text))
    return minutes === parseTimeInput(text);
  const shown = label.toLowerCase().replace(/\s+/g, "");
  if (shown.includes(text)) return true;
  const digits = text.replace(/[^0-9]/g, "");
  if (!digits) return false;
  const hour = Math.floor(minutes / 60);
  const compact = `${hour}${String(minutes % 60).padStart(2, "0")}`;
  return compact.startsWith(digits) || String(hour).includes(digits);
}

export function TimePicker({
  anchor,
  value,
  end = false,
  draft,
  zone,
  locale,
  label,
  onPick,
  onClose,
}: TimePickerProps) {
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useOpenLayer(true, onClose);
  const [style, setStyle] = useState<{ top: number; left: number } | null>(null);
  const current = parseTimeInput(value);
  const dayWords = useText("day");
  const tomorrow = useText("calendar")("create.nextDay");
  const choices = useMemo(
    () => pickerChoices(draft, zone, end, locale, dayWords, tomorrow),
    [draft, zone, end, locale, dayWords, tomorrow],
  );
  const query = /^\d{2}:\d{2}$/.test(value.trim()) ? "" : value;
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

  useLayoutEffect(() => {
    const view = anchor.ownerDocument.defaultView;
    if (!view) return;
    const update = () => {
      const element = root.current;
      if (!element) return;
      const pos = placeDatePicker(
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
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!root.current?.contains(target) && !anchor.contains(target)) onClose();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [anchor, onClose]);

  useLayoutEffect(() => {
    const item = list.current?.querySelector<HTMLElement>(`[data-time="${active?.minutes ?? ""}"]`);
    if (item && list.current)
      list.current.scrollTop = item.offsetTop - (list.current.clientHeight - item.offsetHeight) / 2;
  }, [active, anchor]);

  const body = (
    <div
      ref={root}
      className="calendar-time-picker"
      role="dialog"
      aria-label={label}
      style={style ? { top: style.top, left: style.left } : undefined}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div ref={list} className="calendar-time-picker-list" role="listbox" aria-label={label}>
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
  return createPortal(body, anchor.ownerDocument.body);
}
