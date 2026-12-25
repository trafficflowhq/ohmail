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
import type { ReactNode } from "react";
import type { RowSelection } from "./use-row-selection.js";
import type { RowContact } from "./use-row-contact.js";
import { Rows } from "@ohmail/ui/mail";
import { useText } from "../text/index.js";
import { useRowPeople } from "./people.js";

export interface LetterRowsProps {
  readonly label: string;
  readonly selection?: RowSelection;
  readonly contact?: RowContact;
  readonly rows: readonly EngineMessage[];
  readonly windowed?: {
    readonly start: number;
    readonly total: number;
    readonly top: number;
    readonly bottom: number;
    readonly rowHeight: number;
    readonly slots: readonly (EngineMessage | "gone" | "folded" | null)[];
  };
  /** The cursor's row: the letter open beside the list, or where one column stands the row the keys are on. */
  readonly cursor: string | null;
  /** Slot index and the row's position in this group when only a slice is drawn. */
  readonly slice?: { index: number; first: number; total: number };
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
  windowed,
  cursor,
  slice,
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
    <Rows label={label} many={selection !== undefined}>
      {windowed ? <div data-window-top="" aria-hidden style={{ height: windowed.top }} /> : null}
      {(windowed?.slots ?? rows).map((m, offset) => {
        const index = windowed ? windowed.start + offset : slice && slice.index + offset;
        const place = windowed
          ? { at: windowed.start + offset + 1, of: windowed.total }
          : slice && { at: slice.first + offset + 1, of: slice.total };
        if (m === "folded")
          return <div key={`folded-${index}`} data-index={index} data-folded-row="" aria-hidden />;
        if (m === "gone") return <div key={`gone-${index}`} aria-hidden />;
        if (m === null)
          return (
            <div
              key={`pending-${index}`}
              data-index={index}
              aria-hidden
              style={{ height: windowed?.rowHeight }}
            />
          );
        const { name, address, lead } = lineOf(m);
        /* The header while it is at or before the arrival, else the arrival itself; null when there is neither. */
        const shown = shownDateOf(m);
        const open = m.id === cursor;
        const pick = selection?.rowProps(m.id);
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
            where={where?.(m)}
            tag={tag?.(m)}
            squares={squares?.(m)}
            file={m.hasAttachments ? file : undefined}
            unread={m.unread}
            open={open}
            onOpen={() => press(m.id)}
            actions={{ message: m, verbs, screen: contact?.screen(m), folderMove }}
            menuItems={menuItems ? (target) => menuItems(m, target) : undefined}
            listing={{
              name: `${name}: ${m.subject}`,
              spoken: spoken(m),
              selected: selection?.ids.length ? pick?.picked === true : open,
              stop: open,
              place,
            }}
            mark={{ id: m.id, unseen: m.unread, index }}
          />
        );
      })}
      {windowed ? <div aria-hidden style={{ height: windowed.bottom }} /> : null}
    </Rows>
  );
}
