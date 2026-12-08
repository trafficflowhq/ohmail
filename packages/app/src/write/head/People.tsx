import { useRef, useState, type RefObject } from "react";
import { formatRecipientLine } from "@ohmail/app-logic/writing/compose-from";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { addressLabels, recipientAddressKey } from "@ohmail/app-logic/writing/recipient-lines";
import { parseRecipients } from "@ohmail/app-logic/writing/compose";
import { Menu, MenuItem, MenuRule } from "@ohmail/ui/base";
import {
  Recipients,
  type RecipientFocus,
  type RecipientLine,
  type RecipientPerson,
  type RecipientsProps,
  type RecipientSuggest,
} from "@ohmail/ui/mail";
import { useText, type Text } from "../../text/index.js";
import { useWriteBeside } from "../above.js";
import type { RecipientRow, WriteBeside } from "../ports.js";

const ROWS: readonly RecipientRow[] = ["to", "cc", "bcc"];
const SEP = "\u0000";
const personId = (row: RecipientRow, at: number, entry: string): string => `${row}${SEP}${at}${SEP}${entry}`;
const personOf = (id: string): { row: RecipientRow; at: number; entry: string } => {
  const [row, at, ...rest] = id.split(SEP);
  return { row: row as RecipientRow, at: Number(at), entry: rest.join(SEP) };
};

/** The address in a wire entry ("Name <a@b>" or "a@b"), and the name it wears. */
function nameOf(entry: string): { name: string; address?: string } {
  const angled = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(entry);
  if (angled) return { name: angled[1]!.trim() || angled[2]!.trim(), address: angled[2]!.trim() };
  return { name: entry.trim() };
}

/** The three lines of people, each the wire text of its line. */
export type PeopleRows = { readonly to: string; readonly cc: string; readonly bcc: string };

/** The lines shown, each a person a chip of the line's wire text, marked where it does not parse. */
function linesOf(
  shown: readonly RecipientRow[],
  rows: PeopleRows,
  refusedOf: (row: RecipientRow) => string[],
  beside: WriteBeside,
  t: Text,
): RecipientLine[] {
  const label = { to: t("to"), cc: t("cc"), bcc: t("bcc") };
  return shown.map((row) => {
    const { chips, tail } = beside.lines.split(rows[row]);
    const bad = new Set(refusedOf(row));
    const people = chips.map(nameOf);
    const addresses = people.map((who, at) => {
      const address = who.address ?? who.name;
      return bad.has(chips[at]!) ? address : displayAddress(address);
    });
    const labels = addressLabels(addresses);
    return {
      id: row,
      label: label[row],
      typed: tail,
      people: people.map((who, at): RecipientPerson => {
        const entry = chips[at]!;
        const address = addresses[at]!;
        const label = labels[at]!;
        const named = who.address !== undefined && who.name !== who.address;
        return {
          id: personId(row, at, entry),
          name: who.name,
          ...(who.address !== undefined ? { address: who.address } : {}),
          display: bad.has(entry)
            ? undefined
            : {
                name: named ? who.name : label,
                address: named ? label : undefined,
                accessible: named ? `${who.name} ${address}` : address,
              },
          refused: bad.has(entry) || undefined,
          remove: t("remove", { name: who.name }),
        };
      }),
    };
  });
}

/**
 * The people the account knows, offered while a line is typed in: none already on a line. A person taken is written
 * as every stored address is (`formatRecipientLine`): a name the line's own splitter would tear is left off, the
 * address kept.
 */
function suggestOf(
  rows: PeopleRows,
  write: (row: RecipientRow, chips: readonly string[], tail: string) => void,
  beside: WriteBeside,
  t: Text,
): RecipientSuggest {
  const taken = ROWS.flatMap((row) =>
    beside.lines.split(rows[row]).chips.map((entry) => (nameOf(entry).address ?? entry).toLowerCase()),
  );
  return {
    label: t("suggestions"),
    people: (typed) =>
      beside.suggest(typed, taken).map((p) => ({
        id: p.address,
        name: p.name === "" ? p.address : p.name,
        address: p.address,
        ...(p.they ? { tag: t("wroteToYou") } : {}),
      })),
    onTake: (line, person) => {
      const row = line as RecipientRow;
      const name = person.name === person.address ? null : person.name;
      write(
        row,
        [...beside.lines.split(rows[row]).chips, formatRecipientLine([{ name, address: person.address }])],
        "",
      );
    },
  };
}

function RecipientMenu({
  person,
  anchor,
  keyboard,
  lines,
  focusAfterChange,
  onClose,
  onShowCopyLines,
  onMove,
  onRemove,
}: {
  person: RecipientPerson;
  anchor: HTMLElement;
  keyboard: boolean;
  lines: readonly RecipientLine[];
  focusAfterChange: RefObject<RecipientFocus | null>;
  onClose: () => void;
  onShowCopyLines: () => void;
  onMove: (id: string, row: RecipientRow) => void;
  onRemove: (id: string) => void;
}) {
  const t = useText("write");
  const { row, entry } = personOf(person.id);
  const address = person.refused ? entry : displayAddress(person.address ?? person.name);
  return (
    <Menu
      open
      portal
      fit="beside"
      onClose={onClose}
      anchor={anchor}
      label={address}
      title={address}
      initialFocusOnTouch={keyboard}
    >
      {ROWS.map((other) => (
        <MenuItem
          key={other}
          checked={row === other}
          onPress={(event) => {
            onClose();
            if (row === other) return;
            if (event.detail === 0) {
              const index = lines.find((line) => line.id === other)?.people.length ?? 0;
              focusAfterChange.current = { line: other, index };
            }
            onMove(person.id, other);
          }}
        >
          {t(other)}
        </MenuItem>
      ))}
      <MenuRule />
      <MenuItem
        icon="x"
        onPress={(event) => {
          onClose();
          if (event.detail === 0) {
            if (row !== "to") onShowCopyLines();
            focusAfterChange.current = { line: row };
          }
          onRemove(person.id);
        }}
      >
        {t("removeRecipient")}
      </MenuItem>
    </Menu>
  );
}

interface PeopleProps {
  /** A reply's people folded into names until they are changed; left out, the lines stand. */
  folded?: RecipientsProps["folded"];
  /** The From line (`useFromLine`), or undefined: none is drawn. */
  from?: RecipientsProps["from"];
  rows: PeopleRows;
  /** What does not parse in each line, as the send's plan reads it. */
  invalid: {
    readonly to: readonly string[];
    readonly cc: readonly string[];
    readonly bcc: readonly string[];
  };
  locked: boolean;
  onRows: (next: PeopleRows) => void;
  /** The subject line and its change; left out, none is drawn. */
  subject?: {
    value: string;
    onChange?: (subject: string) => void;
    /** Escape in the subject: a reply's way back to its text. */
    onEscape?: () => void;
  };
  /** A reply's head: the subject is one more line. */
  reply?: boolean;
  /** All three lines stand from the first (a reply's people, opened to be changed). */
  allOpen?: boolean;
  /** What ends the head's first line: the sheet's own controls. */
  tools?: RecipientsProps["tools"];
}

function blindCopyNotice(
  rows: PeopleRows,
  beside: WriteBeside,
  t: Text,
  resolve: (next: PeopleRows) => void,
): RecipientsProps["notice"] {
  const visible = new Set(
    [...parseRecipients(rows.to).addresses, ...parseRecipients(rows.cc).addresses].map(({ address }) =>
      address.toLowerCase(),
    ),
  );
  const overlap = parseRecipients(rows.bcc).addresses.filter(({ address }) =>
    visible.has(address.toLowerCase()),
  );
  if (overlap.length === 0) return undefined;

  const keys = new Set<string | undefined>(overlap.map(({ address }) => address.toLowerCase()));
  const withoutBlindCopies = (value: string): string => {
    const { chips, tail } = beside.lines.split(value);
    return beside.lines.join(
      chips.filter((entry) => !keys.has(recipientAddressKey(entry))),
      keys.has(recipientAddressKey(tail)) ? "" : tail,
    );
  };
  return {
    message: t("blindCopyConflict", {
      list: overlap.map(({ address }) => displayAddress(address)).join(", "),
    }),
    action: t("moveToBccOnly"),
    onPress: () =>
      resolve({ to: withoutBlindCopies(rows.to), cc: withoutBlindCopies(rows.cc), bcc: rows.bcc }),
  };
}

function rowEdits(
  rows: PeopleRows,
  beside: WriteBeside,
  focusAfterChange: RefObject<RecipientFocus | null>,
  onRows: (next: PeopleRows) => void,
) {
  const write = (row: RecipientRow, chips: readonly string[], tail: string): void =>
    onRows({ to: rows.to, cc: rows.cc, bcc: rows.bcc, [row]: beside.lines.join(chips, tail) });
  const remove = (id: string): void => {
    const { row, at } = personOf(id);
    const { chips, tail } = beside.lines.split(rows[row]);
    write(
      row,
      chips.filter((_, i) => i !== at),
      tail,
    );
  };
  const move = (id: string, to: RecipientRow, before: number | null): void => {
    const { row, entry } = personOf(id);
    const moved = beside.lines.move({ rows, move: { entry, from: row, to, before } });
    if (moved === null) return;
    if (row !== to && focusAfterChange.current !== null) {
      const key = recipientAddressKey(entry);
      const index = beside.lines
        .split(moved[to])
        .chips.findIndex((chip) => (key === undefined ? chip === entry : recipientAddressKey(chip) === key));
      focusAfterChange.current = { line: to, index };
    }
    onRows(moved);
  };
  return { write, remove, move };
}

export function People({
  rows,
  invalid,
  locked,
  onRows,
  from,
  subject,
  reply,
  allOpen,
  folded,
  tools,
}: PeopleProps) {
  const t = useText("write");
  const beside = useWriteBeside();
  const [opened, setOpened] = useState(false);
  const [focused, setFocused] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; anchor: HTMLElement; keyboard: boolean } | null>(null);
  const focusAfterChange = useRef<RecipientFocus | null>(null);
  const shown: readonly RecipientRow[] =
    allOpen === true || opened || rows.cc.trim() !== "" || rows.bcc.trim() !== "" ? ROWS : ["to"];
  const refusedOf = (row: RecipientRow): string[] =>
    beside.lines.refused(rows[row], focused === row, [...invalid[row]]);
  const refused = ROWS.flatMap(refusedOf);
  const lines = linesOf(shown, rows, refusedOf, beside, t);
  const notice = blindCopyNotice(rows, beside, t, (next) => {
    focusAfterChange.current = { line: "bcc" };
    onRows(next);
  });
  const { write, remove, move } = rowEdits(rows, beside, focusAfterChange, onRows);
  const suggest = suggestOf(rows, write, beside, t);
  const selected = menu && personOf(menu.id);
  const person = selected && lines.find((line) => line.id === selected.row)?.people[selected.at];
  const activeMenu =
    menu && person?.id === menu.id && !locked && !folded
      ? { anchor: menu.anchor, keyboard: menu.keyboard, person }
      : null;
  const recipients = (
    <Recipients
      from={from}
      lines={lines}
      locked={locked}
      suggest={suggest}
      more={
        shown.length === 1
          ? {
              label: t("more"),
              onPress: (event) => {
                if (event.detail === 0) focusAfterChange.current = { line: "cc" };
                setOpened(true);
              },
            }
          : undefined
      }
      notice={notice}
      refusal={refused.length > 0 ? t("refused", { list: refused.join(", ") }) : undefined}
      reply={reply}
      folded={folded}
      tools={tools}
      subject={
        subject === undefined
          ? undefined
          : { label: t("subject"), placeholder: t("subjectPlaceholder"), ...subject }
      }
      onTypeFocus={(line, hasFocus) => setFocused(hasFocus ? line : null)}
      onType={(line, value) => {
        const row = line as RecipientRow;
        write(row, beside.lines.split(rows[row]).chips, value);
      }}
      onPaste={(line, value) => {
        const row = line as RecipientRow;
        const { chips } = beside.lines.split(rows[row]);
        const entries = value
          .split(/[,;\r\n\t]/)
          .map((entry) => entry.trim())
          .filter(Boolean);
        const last = entries.at(-1);
        const tail = last && parseRecipients(last).invalid.length > 0 ? entries.pop()! : "";
        write(row, [...chips, ...entries], tail);
      }}
      onCommit={(line, value) => {
        const row = line as RecipientRow;
        write(row, [...beside.lines.split(rows[row]).chips, value.trim()], "");
      }}
      onRemove={remove}
      onPerson={(id, anchor, keyboard) => setMenu({ id, anchor, keyboard })}
      openPerson={activeMenu?.person.id}
      focusAfterChange={focusAfterChange}
      onLift={() => setOpened(true)}
      onMove={(id, to) => {
        const { row, at } = personOf(id);
        const line = to.line as RecipientRow;
        /* The kit counts the landing among the people left once the person is lifted; the move counts it among
           the people as they stand, the person still among them: along its own line, a place after it is one more. */
        const before = line === row && to.index >= at ? to.index + 1 : to.index;
        move(id, line, before);
      }}
    />
  );
  return (
    <>
      {recipients}
      {activeMenu && (
        <RecipientMenu
          {...activeMenu}
          lines={lines}
          focusAfterChange={focusAfterChange}
          onClose={() => setMenu(null)}
          onShowCopyLines={() => setOpened(true)}
          onMove={(id, row) => move(id, row, null)}
          onRemove={remove}
        />
      )}
    </>
  );
}
