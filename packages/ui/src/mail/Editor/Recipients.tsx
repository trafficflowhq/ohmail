import { useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Button, Tag } from "../../base/index.js";
import { Icon } from "../../icons/Icon.js";
import { RecipientChip, type RecipientPerson } from "./RecipientChip.js";
import { RecipientType, type RecipientTypeProps, type RecipientSuggest } from "./recipient-type.js";
import { FoldedLine } from "./RecipientsFolded.js";
import { SenderAsk, type SenderQuestion } from "./SenderAsk.js";
import "./recipients.css";
import { useRecipientDrag, type Landing } from "./recipient-drag.js";

/** One line of people: To, Cc, Bcc. */
export interface RecipientLine {
  id: string;
  label: string;
  people: readonly RecipientPerson[];
  /** What is being typed after the last person. */
  typed: string;
}

export type RecipientFocus = { line: string; index?: number };

export interface RecipientsProps {
  /**
   * The mailbox it goes from: a slot to choose it, or the address as plain words; its tag; the draft's state at the
   * line's end, a status a screen reader hears. `stateId`: the state's id, so that the chooser it is about can name it
   * as its description (the kit's `Slot` `describedBy`); left out, it has one of its own.
   */
  from?: {
    label: string;
    value: ReactNode;
    tag?: string;
    tags?: readonly { label: string; id: string }[];
    state?: string;
    stateId?: string;
    long?: boolean;
    /** The editor's current state, with its draft-saving message when it applies. */
    stamp?: { label?: string; hint?: string };
    /** The send state of this letter, held in the From row so the editor and action bar keep their place. */
    sendState?: ReactNode;
  };
  /** One question about the sender, under the From line, and what is said once it was answered. */
  ask?: SenderQuestion;
  askSaid?: string;
  lines: readonly RecipientLine[];
  /** A reply's recipients, folded into names until they are changed. */
  folded?: {
    label: string;
    /** People the answer goes to at another address than its sender's: the address stands whole after the name. */
    asked?: readonly { name: string | null; address: string }[];
    /** The word for those of `asked` who do not stand on the line yet: a press shows them all. */
    askedMore?: (count: number) => string;
    /** Said to a screen reader after that press: how many people it added. */
    askedShown?: (count: number) => string;
    names: string;
    change: { label: string; onPress?: () => void };
  };
  /** The way to the lines that are not shown yet, at the first line's end: "Cc Bcc". */
  more?: RecipientTypeProps["more"];
  /** What ends the head's first line: the sheet's own controls (a docked reply's Expand). */
  tools?: ReactNode;
  /** The people a line can take while it is typed in: its place to type is then a combobox, and they stand under the line. */
  suggest?: RecipientSuggest;
  /** What was refused, as one line under the people: "Not an address: petra@makersfest". Said with each refused person. */
  refusal?: string;
  notice?: { message: string; action: string; onPress: () => void };
  subject?: {
    label: string;
    placeholder: string;
    value: string;
    onChange?: (value: string) => void;
    /** Escape in the subject: the way out it is handed (a reply's: back to its text), taken there and no further. */
    onEscape?: () => void;
  };
  /** A reply: the subject is one more line of the head, not a heading. */
  reply?: boolean;
  /** While the letter sends nothing can be changed. */
  locked?: boolean;
  onType?: (line: string, value: string) => void;
  onTypeFocus?: (line: string, focused: boolean) => void;
  /** Enter, Tab, or leaving the line settles typed words as a person. */
  onCommit?: (line: string, value: string) => void;
  /**
   * A paste containing a separator, inserted into the typed text at the selection. The app makes each whole
   * address a person. A paste without a separator uses the browser's normal text edit.
   */
  onPaste?: (line: string, text: string) => void;
  onRemove?: (person: string) => void;
  /** A press without a move: the person's own menu. */
  onPerson?: (person: string, anchor: HTMLElement, keyboard: boolean) => void;
  /** The person whose menu is open. */
  openPerson?: string;
  /** Focus a chip or an input after the new recipient rows render. Consumed once. */
  focusAfterChange?: RefObject<RecipientFocus | null>;
  /** A person lands in `line`, as the `index`-th of the people already there. */
  onMove?: (person: string, to: Landing) => void;
  /** A drag starts: the app opens the lines that are not shown, so there is a place to land. */
  onLift?: () => void;
}

/**
 * Who a letter goes from and to. A person is moved along a line and between the lines: with the
 * pointer, under a finger after a long press, and with Alt and the arrows on the person itself.
 */
export function Recipients(props: RecipientsProps) {
  const { from, lines, folded, more, refusal, notice, subject, reply, locked } = props;
  const tools = props.tools ? <span className="oh-recipients-tools">{props.tools}</span> : null;
  const { onType, onCommit, onRemove, onPerson, onMove } = props;
  const said = useId();
  const root = useRef<HTMLDivElement | null>(null);
  const ownFocus = useRef<RecipientFocus | null>(null);
  const keep = props.focusAfterChange ?? ownFocus;
  const drag = useRecipientDrag(root, { locked, onMove, onLift: props.onLift });

  const whoOf = (id: string) => findIn(root.current, "person", id);
  const typeOf = (line: string) => findIn(root.current, "type", line);
  /* The old chip may have left the DOM. Find the focus target in the new rows. */
  useLayoutEffect(() => {
    const next = keep.current;
    keep.current = null;
    if (!next) return;
    const person =
      next.index === undefined ? undefined : lines.find((line) => line.id === next.line)?.people[next.index];
    const target = person === undefined ? typeOf(next.line) : whoOf(person.id);
    target?.focus({ preventScroll: true });
  });

  const personKey = (e: KeyboardEvent<HTMLElement>, line: RecipientLine, at: number, l: number) =>
    personKeyOf(e, { lines, line, at, l }, { keep, onMove, onRemove, whoOf, typeOf });
  const typeKey = (e: KeyboardEvent<HTMLInputElement>, line: RecipientLine) =>
    typedKey(e, line, { onCommit, onRemove, whoOf });

  return (
    <div
      ref={root}
      className="oh-recipients"
      data-reply={reply ? "" : undefined}
      data-drag={drag.lifted ? "" : undefined}
      {...drag.root}
    >
      {from ? <FromLine from={from} tools={tools} /> : null}
      <SenderAsk ask={props.ask} said={props.askSaid} root={root} />
      {folded ? (
        <FoldedLine folded={folded} tools={from ? null : tools} />
      ) : (
        lines.map((line, l) => (
          <div
            key={line.id}
            className="oh-recipients-line"
            role="group"
            aria-label={line.label}
            data-line="people"
            data-line-id={line.id}
            data-over={drag.over?.line === line.id ? "" : undefined}
          >
            <b className="oh-recipients-label">{line.label}</b>
            <span className="oh-recipients-flow">
              {line.people.map((person, at) => (
                <RecipientChip
                  key={person.id}
                  person={person}
                  locked={locked}
                  said={refusal ? said : undefined}
                  lifted={drag.lifted?.id === person.id}
                  expanded={onPerson ? props.openPerson === person.id : undefined}
                  onPress={(anchor, keyboard) => {
                    if (!drag.moved()) onPerson?.(person.id, anchor, keyboard);
                  }}
                  onRemove={() => {
                    onRemove?.(person.id);
                    typeOf(line.id)?.focus({ preventScroll: true });
                  }}
                  onKeyDown={(e) => personKey(e, line, at, l)}
                  onPointerDown={(e) => drag.press(e, person, line.id)}
                />
              ))}
              <RecipientType
                line={line}
                locked={locked}
                suggest={props.suggest}
                more={more && l === 0 && !locked ? more : undefined}
                onType={onType}
                onCommit={onCommit}
                onTypeFocus={props.onTypeFocus}
                onKeys={(e) => {
                  if (more && l === 0 && toSubject(e)) return;
                  typeKey(e, line);
                }}
                onPaste={props.onPaste}
              />
            </span>
            {l === 0 && !from ? tools : null}
          </div>
        ))
      )}
      {refusal && !folded ? <Refused id={said}>{refusal}</Refused> : null}
      {notice && !folded ? (
        <div className="oh-recipients-notice">
          <p role="status" className="oh-text">
            {notice.message}
          </p>
          {!locked ? (
            <Button kind="quiet" size="s" wrap onPress={notice.onPress}>
              {notice.action}
            </Button>
          ) : null}
        </div>
      ) : null}
      {subject ? <SubjectLine subject={subject} reply={reply} locked={locked} /> : null}
      {drag.lifted ? (
        <>
          {drag.caret ? <i className="oh-recipients-caret" style={drag.caret} aria-hidden="true" /> : null}
          <span className="oh-recipients-ghost" style={drag.ghost} aria-hidden="true">
            <RecipientChip person={drag.lifted} locked />
          </span>
        </>
      ) : null}
    </div>
  );
}

/** What was refused, under the people: each refused person points at it. */
function Refused({ id, children }: { id: string; children: string }) {
  return (
    <p id={id} className="oh-text oh-recipients-refusal">
      <Icon name="warn" size={18} />
      <span>{children}</span>
    </p>
  );
}

/** The element of this editor that carries `data-<attr>` with the value `id`. */
const findIn = (root: HTMLElement | null, attr: "person" | "type", id: string) =>
  [...(root?.querySelectorAll<HTMLElement>(`[data-${attr}]`) ?? [])].find((el) => el.dataset[attr] === id);

/**
 * Enter or Tab on typed words makes a person; Backspace on nothing takes the last one; Left goes to it. A modified
 * Enter or Tab is never a person's: Mod+Enter is Send's chord, and it reaches the keymap with the words as typed.
 */
function typedKey(
  e: KeyboardEvent<HTMLInputElement>,
  line: RecipientLine,
  to: Pick<RecipientsProps, "onCommit" | "onRemove"> & { whoOf: (id: string) => HTMLElement | undefined },
) {
  const last = line.people[line.people.length - 1];
  const input = e.currentTarget;
  const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
  if ((e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) && plain && input.value.trim()) {
    e.preventDefault();
    to.onCommit?.(line.id, input.value);
  } else if (e.key === "Backspace" && !input.value && last) {
    e.preventDefault();
    to.onRemove?.(last.id);
  } else if (e.key === "ArrowLeft" && !input.selectionStart && !input.selectionEnd && last) {
    e.preventDefault();
    to.whoOf(last.id)?.focus({ preventScroll: true });
  }
}

function FromLine({ from, tools }: { from: NonNullable<RecipientsProps["from"]>; tools: ReactNode }) {
  const own = useId();
  const sender =
    typeof from.value === "string" ? <span className="oh-recipients-static">{from.value}</span> : from.value;
  return (
    <div className="oh-recipients-line" data-line="from" data-long={from.long ? "" : undefined}>
      <b className="oh-recipients-label">{from.label}</b>
      {from.tag ? (
        <span className="oh-recipients-sender">
          {sender}
          <Tag wrap>{from.tag}</Tag>
        </span>
      ) : (
        sender
      )}
      {from.tags?.map(({ label, id }) => (
        <Tag key={id} id={id}>
          {label}
        </Tag>
      ))}
      {from.state ? (
        <span id={from.stateId ?? own} role="status" className="oh-recipients-state">
          {from.state}
        </span>
      ) : null}
      {from.sendState}
      {from.stamp?.label ? <span className="oh-recipients-stamp">{from.stamp.label}</span> : null}
      {from.stamp?.hint ? (
        <span className="oh-vh" role="status">
          {from.stamp.hint}
        </span>
      ) : null}
      {tools}
    </div>
  );
}

/** After the people comes the subject. The way to more lines is one step back from it (Shift and Tab). */
function toSubject(e: KeyboardEvent<HTMLInputElement>): boolean {
  if (e.key !== "Tab" || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.currentTarget.value.trim())
    return false;
  const subject = e.currentTarget
    .closest(".oh-recipients")
    ?.querySelector<HTMLElement>(".oh-recipients-subject:not([readonly])");
  if (!subject) return false;
  e.preventDefault();
  subject.focus({ preventScroll: true });
  return true;
}

/** After the subject comes the letter. Its format bar is one step back from the text (Shift and Tab). */
function intoText(e: KeyboardEvent<HTMLElement>) {
  const text = e.currentTarget
    .closest(".oh-composer")
    ?.querySelector<HTMLElement>('.oh-composer-text :is([contenteditable="true"], textarea)');
  if (!text) return;
  e.preventDefault();
  text.focus({ preventScroll: true });
}

function SubjectLine({
  subject,
  reply,
  locked,
}: Required<Pick<RecipientsProps, "subject">> & Pick<RecipientsProps, "reply" | "locked">) {
  const Subject = reply ? "input" : "textarea";
  return (
    <div className="oh-recipients-line" data-line="subject">
      {/* Its word stands in the people's own label column; the field carries the same name for a screen reader. */}
      <b className="oh-recipients-label" aria-hidden="true">
        {subject.label}
      </b>
      <Subject
        className="oh-control oh-recipients-subject"
        {...(reply ? { type: "text" } : { rows: 1, spellCheck: false })}
        aria-label={subject.label}
        placeholder={subject.placeholder}
        autoComplete="off"
        readOnly={locked || subject.onChange === undefined}
        value={subject.value}
        onChange={(e) => subject.onChange?.(e.target.value)}
        onKeyDown={(e) => {
          const plain = !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
          /* A key that belongs to a word being composed; one browser says so by the code alone. */
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          if (e.key === "Tab" && plain) return intoText(e);
          if (e.key !== "Escape" || subject.onEscape === undefined) return;
          e.preventDefault();
          e.stopPropagation();
          subject.onEscape();
        }}
      />
    </div>
  );
}

/**
 * Alt and an arrow moves a person along its line or to the next line, and the keys stay on it;
 * Backspace or Delete takes it out; Left and Right walk the people and reach the typed words.
 */
function personKeyOf(
  e: KeyboardEvent<HTMLElement>,
  { lines, line, at, l }: { lines: readonly RecipientLine[]; line: RecipientLine; at: number; l: number },
  to: Pick<RecipientsProps, "onMove" | "onRemove"> & {
    keep: RefObject<RecipientFocus | null>;
    whoOf: (id: string) => HTMLElement | undefined;
    typeOf: (line: string) => HTMLElement | undefined;
  },
) {
  const person = line.people[at]!;
  const move = (where: Landing) => {
    e.preventDefault();
    to.keep.current = where;
    to.onMove?.(person.id, where);
  };
  if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    const next = lines[l + (e.key === "ArrowUp" ? -1 : 1)];
    if (next) move({ line: next.id, index: next.people.length });
  } else if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
    const index = at + (e.key === "ArrowLeft" ? -1 : 1);
    if (index >= 0 && index < line.people.length) move({ line: line.id, index });
  } else if (e.key === "Backspace" || e.key === "Delete") {
    e.preventDefault();
    to.onRemove?.(person.id);
    to.typeOf(line.id)?.focus({ preventScroll: true });
  } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    const next = line.people[at + (e.key === "ArrowLeft" ? -1 : 1)];
    if (next) to.whoOf(next.id)?.focus({ preventScroll: true });
    else if (e.key === "ArrowRight") to.typeOf(line.id)?.focus({ preventScroll: true });
    else return;
    e.preventDefault();
  }
}
