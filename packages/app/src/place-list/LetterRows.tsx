import { MailRow } from "./MailRowMenu.js";
/**
 * THE ROWS OF A LIST PLACE beside the reader: one row a letter, who wrote it (or whom it went to), its subject, its
 * first words and its hour, the cursor's row marked, and what the place says beside it (where it is, a tag). Pure
 * drawing over the place's model: a press opens.
 */
import type { ListMenuItem } from "./ListMenu.js";
import type { MenuTarget } from "./MailRowMenu.js";
import type { ListVerbs } from "@ohmail/app-logic/place-list";
import { useSentLabel } from "@ohmail/app-logic/text/row-copy";
import { sentRowRecipient, shownDateOf } from "@ohmail/app-logic/text/format";
import type { EngineMessage } from "@ohmail/wire";
import { useRef, type ReactNode } from "react";
import type { RowSelection } from "./use-row-selection.js";
import type { RowContact } from "./use-row-contact.js";
import { useText } from "../text/index.js";
import { useRowPeople } from "./people.js";
import { useListStop } from "./list-stop.js";
import { RowSlice, type DrawnPart } from "./WindowRows.js";

const WHOLE: DrawnPart = { start: 0 };

export interface LetterRowsProps {
  readonly label: string;
  readonly selection?: RowSelection;
  readonly contact?: RowContact;
  /** The rows drawn. A slot of a windowed list may still be without its letter. */
  readonly rows: readonly (EngineMessage | "gone" | "folded" | null)[];
  /** Which part of the list they are, where it is not drawn whole. */
  readonly drawn?: DrawnPart;
  /** How much room a slot takes whose letter is not here yet. */
  readonly rowHeight?: number;
  /** The cursor's row: the letter open beside the list, or where one column stands the row the keys are on. */
  readonly cursor: string | null;
  readonly press: (id: string) => void;
  /** An instant as the row prints it. */
  readonly stamp: (iso: string) => string;
  /** What line one says, where the place names a letter its own way: else the sender, or whom one's own went to. */
  readonly who?: (m: EngineMessage) => string;
  /** The place the letter is in, as a word. */
  readonly where?: (m: EngineMessage) => string | undefined;
  /** One tag, whole. */
  readonly tag?: (m: EngineMessage) => ReactNode;
  readonly squares?: (m: EngineMessage) => ReactNode;
  /** The paper-clip's name, on a letter that carries a file. */
  readonly file?: string;
  /** The words a screen reader hears after the name: unread or read. */
  readonly spoken: (m: EngineMessage) => string;
  /** A row's own menu (a right click, or the key that opens one), where the place has one: at the pointer. */
  readonly verbs?: ListVerbs;
  readonly folderMove?: boolean;
  readonly menuItems?: (m: EngineMessage, target: MenuTarget) => readonly ListMenuItem[];
}

export function LetterRows({
  label,
  selection,
  contact,
  rows,
  drawn,
  rowHeight,
  cursor,
  press,
  stamp,
  who,
  where,
  tag,
  squares,
  file,
  spoken,
  verbs,
  folderMove,
  menuItems,
}: LetterRowsProps) {
  const rowPeople = useRowPeople();
  const sentLabel = useSentLabel(useText("ohbox"));
  const rowsRef = useRef<HTMLDivElement>(null);
  /* `rows` are the drawn ones; the slots without a letter are no stop. */
  const stopKey = useListStop(
    rows.flatMap((slot) => (slot === null || slot === "gone" || slot === "folded" ? [] : [slot.id])),
    cursor,
    rowsRef,
  );
  /* One's own letter is about whom it went to, as in the Ohbox: "Me → name", their circle and their address. */
  const lineOf = (m: EngineMessage) => {
    const from = { name: m.from.name ?? m.from.address, address: m.from.address };
    const sent = who ? null : sentLabel(m);
    const to = sent && sentRowRecipient(m);
    if (!sent || !to) return { name: who?.(m) ?? from.name, address: from.address, lead: from };
    const one = to.extra === 0 && m.to?.[0]?.name ? to.address : undefined;
    return { name: sent.label, address: one, lead: to };
  };
  return (
    <RowSlice label={label} rowsRef={rowsRef} items={rows} drawn={drawn ?? WHOLE}>
      {(m, slot, place) => {
        const index = drawn && slot;
        if (m === "folded")
          return <div key={`folded-${index}`} data-index={index} data-folded-row="" aria-hidden />;
        if (m === "gone") return <div key={`gone-${index}`} aria-hidden />;
        if (m === null)
          return (
            <div key={`pending-${index}`} data-index={index} aria-hidden style={{ height: rowHeight }} />
          );
        const { name, address, lead } = lineOf(m);
        /* The header while it is at or before the arrival, else the arrival itself; null when there is neither. */
        const shown = shownDateOf(m);
        const open = m.id === cursor;
        const pick = selection?.rowProps(m.id);
        /* The place and the file once each: shown on the row and said after the spoken words. */
        const location = where?.(m);
        const attachment = m.hasAttachments ? file : undefined;
        return (
          <MailRow
            key={m.id}
            {...pick}
            who={name}
            address={address}
            {...rowPeople(m, lead)}
            subject={m.subject}
            preview={m.snippet ?? undefined}
            when={shown === null ? undefined : stamp(shown)}
            where={location}
            tag={tag?.(m)}
            squares={squares?.(m)}
            file={attachment}
            unread={m.unread}
            open={open}
            onOpen={() => press(m.id)}
            actions={{ message: m, verbs, screen: contact?.screen(m), folderMove }}
            menuItems={menuItems ? (target) => menuItems(m, target) : undefined}
            listing={{
              name: m.subject ? `${name}: ${m.subject}` : name,
              spoken: [spoken(m), location, attachment].filter(Boolean).join(" · "),
              selected: selection?.ids.length ? pick?.picked === true : open,
              stop: m.id === stopKey,
              place,
            }}
            mark={{ id: m.id, unseen: m.unread, index }}
          />
        );
      }}
    </RowSlice>
  );
}
