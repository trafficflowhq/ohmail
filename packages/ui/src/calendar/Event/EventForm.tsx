import type { MouseEventHandler, ReactNode, Ref } from "react";
import { Avatar, Button, Slot, Switch, useSaidOnArrival, type SuggestionField } from "../../base/index.js";
import { Icon, type IconName } from "../../icons/Icon.js";
import { CalendarSquare } from "../Grids/CalendarSquare.js";
import type { CalendarTone } from "../tone.js";
import "../../base/Primitives/slot.css";
import "./event-form.css";
import { eventField } from "./EventField.js";
import { PlaceButton } from "./PlaceButton.js";
import type { TimeFieldProps } from "./TimeField.js";

/** One thing in a row of the form. A row is made of these, in the order given. */
export type EventFormItem =
  /** A word that opens a menu: the day, the repeat, the calendar. `none`: nothing chosen yet. `fill`: a proposal to take. */
  | {
      kind: "slot";
      value: string;
      label: string;
      state?: "fill" | "none" | "done";
      disabled?: boolean;
      hidden?: boolean;
      expanded?: boolean;
      popup?: "dialog";
      onPress?: MouseEventHandler<HTMLButtonElement>;
    }
  /** A proposal you take by pressing it: an invitee the typed line named. It opens no menu. */
  | { kind: "take"; value: string; label: string; onPress?: () => void }
  /** A time, typed. */
  | ({ kind: "time" } & TimeFieldProps)
  /**
   * One line of text: the place. `suggests`: it offers while it is typed in, and is then the combobox of a
   * suggestion list (what `useSuggestions` hands for its field, which carries the text and its change); `ref`
   * is the field itself, for the list to stand at.
   */
  | {
      kind: "text";
      value: string;
      label: string;
      placeholder?: string;
      onChange?: (value: string) => void;
      suggests?: SuggestionField;
      ref?: Ref<HTMLInputElement>;
    }
  | {
      kind: "openText";
      value: string;
      label: string;
      placeholder: string;
      ref: Ref<HTMLButtonElement>;
      onPress: () => void;
    }
  | { kind: "status"; text: string }
  /** Several lines: the notes. Enter is a new line here. */
  | {
      kind: "notes";
      value: string;
      label: string;
      placeholder?: string;
      /** The field itself, for whoever adds the row to bring it the focus. */
      ref?: Ref<HTMLTextAreaElement>;
      onChange?: (value: string) => void;
    }
  /** A quiet word between two things: "to", "Invite". */
  | { kind: "word"; text: string }
  /** A quiet line that is cut where the row ends: a call's address. */
  | { kind: "note"; text: string }
  /** A switch with its name, at the row's end: All day. */
  | { kind: "switch"; label: string; on: boolean; onChange?: (on: boolean) => void }
  /** A word that is on or off: Private. */
  | { kind: "toggle"; label: string; icon?: IconName; on: boolean; onChange?: (on: boolean) => void }
  /** An invitee: the name opens what can be said about them; `note` stands after the name ("optional"). */
  | {
      kind: "person";
      name: string;
      address: string;
      note?: string;
      bookingNote?: string;
      label?: string;
      declined?: boolean;
      expanded?: boolean;
      onPress?: MouseEventHandler<HTMLButtonElement>;
      remove?: { label: string; onPress?: () => void };
    }
  /** A file or a link the event carries. */
  | {
      kind: "file";
      name: string;
      size?: string;
      link?: boolean;
      remove?: { label: string; onPress?: () => void };
    }
  /** A word that leads out: Open in Maps. */
  | { kind: "link"; text: string; href?: string; title?: string; onPress?: () => void }
  /** Takes away what the row holds: the call. */
  | { kind: "remove"; label: string; onPress?: () => void };

export interface EventFormRow {
  id: string;
  /** What leads the row: a glyph, or the square of the calendar it goes to. */
  icon?: IconName;
  mark?: CalendarTone;
  items: readonly EventFormItem[];
  below?: ReactNode;
}

export interface EventFormProps {
  /** The rows that hold something, in the form's fixed order. */
  rows: readonly EventFormRow[];
  /** What is still empty waits as a word in the last line. `label` names it where the word is shorter. */
  adds?: readonly {
    id: string;
    word: string;
    label?: string;
    icon: IconName;
    onPress?: MouseEventHandler<HTMLButtonElement>;
  }[];
  /** The rest of what can be added, behind one glyph. */
  more?: { label: string; expanded?: boolean; onPress?: () => void };
  cancel?: { label: string; disabled?: boolean; onPress?: () => void };
  /** Add or Save, at the last line's end. */
  submit?: { label: string; keyHint?: string; disabled?: boolean; onPress?: () => void };
}

function remove(r: { label: string; onPress?: () => void }, key?: number): ReactNode {
  return (
    <button
      key={key}
      type="button"
      className="oh-control oh-evform-x"
      aria-label={r.label}
      data-tip={r.label}
      onClick={r.onPress}
    >
      <Icon name="x" size={16} className="oh-evform-x-ico" />
    </button>
  );
}

/** A field: a time, a line of words, or the notes. */
/** A person or a file the event holds, with the way to take it off. */
function held(it: Extract<EventFormItem, { kind: "person" | "file" }>, key: number): ReactNode {
  switch (it.kind) {
    case "person": {
      const identity = (
        <>
          <Avatar name={it.name} address={it.address} size="xs" />
          <span className="oh-evform-name-text">{it.name}</span>
          {it.name.toLowerCase() !== it.address.toLowerCase() && (
            <small className="oh-evform-name-note oh-evform-name-text" title={it.address}>
              {it.address}
            </small>
          )}
          {it.note ? <small className="oh-evform-name-note">{it.note}</small> : null}
        </>
      );
      return (
        <span
          key={key}
          className="oh-evform-who"
          data-booking={it.bookingNote ? "" : undefined}
          data-declined={it.declined ? "" : undefined}
        >
          {it.onPress ? (
            <button
              type="button"
              className="oh-control oh-evform-name"
              aria-haspopup="menu"
              aria-expanded={it.expanded ?? false}
              aria-label={it.label}
              onClick={it.onPress}
            >
              {identity}
            </button>
          ) : (
            <span className="oh-evform-name">{identity}</span>
          )}
          {it.bookingNote ? <small className="oh-evform-word">{it.bookingNote}</small> : null}
          {it.remove ? remove(it.remove) : null}
        </span>
      );
    }
    case "file":
      return (
        <span key={key} className="oh-evform-who" data-file="">
          <Icon name={it.link ? "go" : "clip"} size={16} className="oh-evform-file-ico" />
          <span className="oh-evform-name-text">{it.name}</span>
          {it.size ? <small className="oh-evform-name-note">{it.size}</small> : null}
          {it.remove ? remove(it.remove) : null}
        </span>
      );
  }
}

/** A value that adds something to its label: shown as a description only when it differs. */
function descriptionOf(value: string, label: string): string | undefined {
  return value && value !== label ? value : undefined;
}

/** One status line: its words are drawn at once but kept from a screen reader for two frames, so a reader
 * already on the page hears them as a change. */
function StatusNote({ text }: { text: string }) {
  const held = useSaidOnArrival(true);
  return (
    <span className="oh-evform-status" role="status">
      <span aria-hidden={held || undefined}>{text}</span>
    </span>
  );
}

function item(it: EventFormItem, key: number): ReactNode {
  switch (it.kind) {
    case "slot":
      return it.hidden ? null : (
        <Slot
          key={key}
          kind={it.state}
          label={it.label}
          popup={it.popup}
          expanded={it.expanded}
          disabled={it.disabled}
          description={descriptionOf(it.value, it.label)}
          onPress={it.onPress}
        >
          {it.value}
        </Slot>
      );
    case "take":
      return (
        <button
          key={key}
          type="button"
          className="oh-control oh-slot"
          data-kind="fill"
          aria-label={it.label}
          data-tip={it.label}
          onClick={it.onPress}
        >
          {it.value}
        </button>
      );
    case "time":
    case "text":
    case "notes":
      return eventField(it, key);
    case "openText":
      return (
        <PlaceButton
          key={key}
          className="oh-control oh-evform-field"
          data-kind="open-text"
          aria-label={it.label}
          description={descriptionOf(it.value, it.label)}
          aria-haspopup="dialog"
          ref={it.ref}
          onClick={it.onPress}
        >
          {it.value || it.placeholder}
        </PlaceButton>
      );
    case "status":
      return <StatusNote key={key} text={it.text} />;
    case "word":
      return (
        <span key={key} className="oh-evform-word">
          {it.text}
        </span>
      );
    case "note":
      return (
        <span key={key} className="oh-evform-note">
          {it.text}
        </span>
      );
    case "switch":
      return (
        <label key={key} className="oh-evform-switch">
          <span aria-hidden="true">{it.label}</span>
          <Switch label={it.label} on={it.on} onChange={it.onChange} />
        </label>
      );
    case "toggle":
      return (
        <button
          key={key}
          type="button"
          className="oh-control oh-evform-toggle"
          role="switch"
          aria-checked={it.on}
          onClick={() => it.onChange?.(!it.on)}
        >
          {it.icon ? <Icon name={it.icon} size={16} className="oh-evform-toggle-ico" /> : null}
          <span>{it.label}</span>
        </button>
      );
    case "person":
    case "file":
      return held(it, key);
    case "link":
      return (
        <PlaceButton
          key={key}
          className="oh-control oh-evform-link"
          data-link-href={it.href}
          description={it.title}
          data-tip={it.title}
          onClick={it.onPress}
        >
          {it.text}
        </PlaceButton>
      );
    case "remove":
      return remove(it, key);
  }
}

/**
 * One form for a new event and for an edit: rows led by a glyph, in a fixed order. A row stands
 * only when it holds something; what is empty waits as a word in the last line.
 */
export function EventForm({ rows, adds, more, submit, cancel }: EventFormProps) {
  return (
    <div className="oh-evform">
      <div className="oh-evform-rows">
        {rows.map((row) => (
          <div key={row.id} className="oh-evform-row">
            <span className="oh-evform-lead" aria-hidden="true">
              {row.mark !== undefined ? (
                <CalendarSquare tone={row.mark} />
              ) : row.icon ? (
                <Icon name={row.icon} size={20} className="oh-evform-lead-ico" />
              ) : null}
            </span>
            <div className="oh-evform-value">{row.items.map(item)}</div>
            {row.below && <div className="oh-evform-below">{row.below}</div>}
          </div>
        ))}
      </div>
      {adds?.length || more || submit || cancel ? (
        <div className="oh-evform-last">
          <div className="oh-evform-adds">
            {adds?.map((a) => (
              <button
                key={a.id}
                type="button"
                className="oh-control oh-evform-add"
                aria-label={a.label}
                data-tip={a.label}
                onClick={a.onPress}
              >
                <Icon name={a.icon} size={16} className="oh-evform-add-ico" />
                <span>{a.word}</span>
              </button>
            ))}
            {more ? (
              <button
                type="button"
                className="oh-control oh-evform-add"
                data-bare=""
                aria-label={more.label}
                data-tip={more.label}
                aria-haspopup="menu"
                aria-expanded={more.expanded ?? false}
                onClick={more.onPress}
              >
                <Icon name="more" size={16} className="oh-evform-add-ico" />
              </button>
            ) : null}
          </div>
          {submit || cancel ? (
            <div className="oh-evform-verbs">
              {cancel && (
                <Button kind="quiet" size="s" disabled={cancel.disabled} onPress={cancel.onPress}>
                  {cancel.label}
                </Button>
              )}
              {submit && (
                <Button
                  size="s"
                  disabled={submit.disabled}
                  keyHint={submit.keyHint}
                  keyShown
                  onPress={submit.onPress}
                >
                  {submit.label}
                </Button>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
