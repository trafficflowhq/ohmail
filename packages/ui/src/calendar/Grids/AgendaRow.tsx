import { SaveMark, type SaveMarkKind } from "./SaveMark.js";
import { useKeysFollowStop } from "../../mail/Lists/row-stop.js";
import { useReplacementFocus } from "../../base/use-replacement-focus.js";
import {
  useRef,
  useId,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from "react";
import { cssPoint } from "../../base/ui-zoom.js";
import { rowOpenKey } from "../../base/row-open-key.js";
import { Icon, type IconName } from "../../icons/Icon.js";
import { cx, toneOf, toneStyle, type CalendarTone } from "../tone.js";
import { CalendarSquare } from "./CalendarSquare.js";
import { DayGrips, type EventChipProps } from "./EventChip.js";
import "./agenda-row.css";

/** What stands in the gutter: the calendar's square, an outline (on no calendar yet), the letter's glyph (found in mail), dated mail's glyph, a draft's dashes. */
export type AgendaMark =
  | { kind: "calendar"; tone: CalendarTone }
  | { kind: "outlined" }
  | { kind: "found" }
  | { kind: "mail"; icon: IconName }
  | { kind: "draft"; tone: CalendarTone };

export interface AgendaRowProps {
  mark: AgendaMark;
  title: string;
  recordId?: string;
  saveMark?: SaveMarkKind;
  saving?: boolean;
  /** What stands where the time does: the hours, "all day", "until 10:00", or the day in a list across many days. */
  time: string;
  /** The second line: the place, who it is from. */
  second?: string;
  /** Before the time: a tag. */
  tag?: ReactNode;
  /** On now: bold, and its time in the hot ink. */
  now?: boolean;
  /** A lighter drawing: maybe, a found event, dated mail. */
  quiet?: boolean;
  /** Cancelled, or declined and still shown: struck. */
  off?: boolean;
  /** It waits for you: the dot before the time. */
  waits?: boolean;
  /** The one that is open. */
  open?: boolean;
  /** The keys are on it: it wears the ground a row under the pointer wears. */
  cursor?: boolean;
  /** Search results wear their calendar’s tint. */
  tinted?: boolean;
  /** What the typing line makes: dashed, and no button. */
  draft?: boolean;
  /** Controls of the row's own under its lines: the answers, Add. */
  tail?: ReactNode;
  /** Place the controls beside both lines where the window has room. */
  tailAtEnd?: boolean;
  /** The accessible name, where the words drawn do not say enough. */
  label?: string;
  listing?: { position: number; total: number; stop: boolean; select: () => void; description?: string };
  hold?: import("react").HTMLAttributes<HTMLDivElement>;
  onOpen?: () => void;
  /** A right click, the menu key or Shift F10: the row's menu, where the pointer is. */
  onMenu?: (at: { x: number; y: number }) => void;
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
  onPointerDown?: (event: PointerEvent<HTMLDivElement>) => void;
  dayEdges?: EventChipProps["dayEdges"];
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  ref?: Ref<HTMLDivElement>;
}

function gutter(mark: AgendaMark): ReactNode {
  if (mark.kind === "calendar") return <CalendarSquare eventMark="list" tone={mark.tone} size={12} />;
  if (mark.kind === "outlined") return <i className="oh-erow-out" aria-hidden />;
  if (mark.kind === "draft") return <i className="oh-erow-drsq" aria-hidden />;
  if (mark.kind === "found") {
    return (
      <i className="oh-erow-found" aria-hidden>
        <Icon name="frommail" size={16} className="oh-erow-ico" />
      </i>
    );
  }
  return <Icon name={mark.icon} size={18} className="oh-erow-ico" />;
}

/** The controls of the row's own. When one takes the place of another, the keyboard stays on the new one. */
function RowTail({ children }: { children: ReactNode }) {
  /* The row keeps the place when the whole tail goes away, so the hook must stay mounted with it. */
  const host = useRef<HTMLElement | null>(null);
  const keep = useReplacementFocus(
    host,
    (row) =>
      row.querySelector<HTMLElement>(".oh-erow-tail button:not(:disabled):not([aria-disabled=true])") ?? row,
  );
  if (children === null || children === undefined || children === false) return null;
  return (
    <span
      className="oh-erow-tail"
      {...keep}
      onFocus={(e) => {
        host.current = e.currentTarget.parentElement;
        keep.onFocus(e);
      }}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {children}
    </span>
  );
}

/**
 * One event in a list: the Agenda, Invitations, From mail, Search. A press takes the calendar to
 * the event and opens it there; the open row is marked and nothing moves under the press.
 */
export function AgendaRow(p: AgendaRowProps) {
  const stop = useKeysFollowStop(p.listing?.stop);
  /* A reader without aria-description keeps the description only where a hidden node carries it. */
  const saidId = useId();
  const said = !p.draft && p.listing?.description ? saidId : undefined;
  /* With a tail and no given label, the name is the drawn words alone, not the controls. */
  const named = p.tail && !p.label && !p.draft ? [`${saidId}-first`, `${saidId}-second`] : undefined;
  const tone = p.mark.kind === "draft" || (p.tinted && p.mark.kind === "calendar") ? p.mark.tone : null;
  const own = toneOf(tone);
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    p.onKeyDown?.(event);
    if (event.altKey || event.ctrlKey || event.metaKey || !rowOpenKey(event)) return;
    p.onOpen?.();
  };
  const menu = p.onMenu
    ? (event: MouseEvent<HTMLDivElement>) => {
        event.preventDefault();
        p.onMenu?.(cssPoint(event));
      }
    : undefined;
  const press = p.draft
    ? {}
    : {
        role: "button",
        tabIndex: p.listing && !p.listing.stop ? -1 : 0,
        "data-stop": p.listing ? "" : undefined,
        "aria-current": p.listing && p.open ? true : undefined,
        "aria-description": p.listing?.description,
        "aria-describedby": said,
        onFocus: p.listing?.select,
        /* The navigation row has nothing to expand; it keeps the open value it was given, if any. */
        "aria-expanded": p.mark.kind === "mail" ? p.open : (p.open ?? false),
        "aria-label": p.label,
        "aria-labelledby": named?.join(" "),
        onClick: p.onOpen,
        onKeyDown: key,
        onPointerDown: p.onPointerDown,
        onContextMenu: p.onContextMenu ?? menu,
      };
  const row = (
    <div
      ref={p.listing ? stop : p.ref}
      className={cx("oh-erow", own.className)}
      data-tone={own["data-tone"]}
      data-record={p.recordId}
      aria-busy={p.saving || undefined}
      style={toneStyle(tone)}
      data-now={p.now ? "" : undefined}
      data-quiet={p.quiet ? "" : undefined}
      data-off={p.off ? "" : undefined}
      data-open={p.open ? "" : undefined}
      data-tinted={p.tinted && p.mark.kind === "calendar" && tone !== null ? "" : undefined}
      data-cursor={p.cursor ? "" : undefined}
      data-draft={p.draft ? "" : undefined}
      data-tail={p.tail ? (p.tailAtEnd ? "end" : "") : undefined}
      {...p.hold}
      {...press}
    >
      <span className="oh-erow-mark">{gutter(p.mark)}</span>
      <span id={named?.[0]} className="oh-erow-first">
        <span className="oh-erow-title">{p.title}</span>
        <span className="oh-erow-room" />
        {p.saveMark ? (
          <SaveMark kind={p.saveMark} />
        ) : p.saving ? (
          <span className="oh-cal-save" aria-hidden />
        ) : null}
        {p.waits ? <span className="oh-cal-wait" aria-hidden /> : null}
        {p.tag}
        <time className="oh-erow-time">{p.time}</time>
      </span>
      {/* With nothing to say below, the title stands level with its mark. */}
      {p.second || p.tail ? (
        <span id={named?.[1]} className="oh-erow-second">
          {p.second}
        </span>
      ) : null}
      {p.dayEdges && <DayGrips {...p.dayEdges} />}
      <RowTail>{p.tail}</RowTail>
    </div>
  );
  return p.listing ? (
    <div ref={p.ref} role="listitem" aria-posinset={p.listing.position} aria-setsize={p.listing.total}>
      {row}
      {said && p.listing ? (
        <span id={said} hidden>
          {p.listing.description}
        </span>
      ) : null}
    </div>
  ) : (
    row
  );
}
