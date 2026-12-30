import { useDisplayChoice } from "@ohmail/app-logic/consent";
import { mailboxChipKey, useStoredSnapshot } from "@ohmail/app-logic/storage/persisted-ui";
import { useWritingIfMounted } from "../write/above.js";
import { useLandingRowKey } from "@ohmail/app-logic/writing/writing-of";
/**
 * ONE GROUP OF THE OHBOX: its heading and its rows, as items in one list. Each row is the kit's row; what it
 * says comes from the model (who waits, whether it is open, Done) and from the shell's words (names, times, tags).
 */
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useThreadOrder } from "../reader/thread-order.js";
import { readMailboxChip } from "./mailbox-chip.js";
import { Contact } from "../reader/contact/Screening.js";
import type { EngineMessage } from "@ohmail/wire";
import type { OhboxRow } from "@ohmail/client-engine";
import type { OhboxListModel } from "@ohmail/app-logic/ohbox";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import { useHeldRowRoutes } from "../reader/contact/route-sender.js";
import { useMessageWindowOf } from "../frame/windows.js";
import { GroupHeading } from "@ohmail/ui/mail";
import { RowSlice } from "../place-list/WindowRows.js";
import { FrameContext } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import type { ContactOf } from "../reader/contact/Contact.js";
import { useText } from "../text/index.js";
import type { OhboxBeside } from "./beside.js";
import { OhboxRowMenu } from "./OhboxRowMenu.js";
import { OhboxRowItem, type OhboxRowItemProps } from "./OhboxRowItem.js";

export interface OhboxGroupProps {
  model: OhboxListModel;
  beside: OhboxBeside;
  displayOnly?: boolean;
  /** The group's name, said by its heading and its list. */
  name: string;
  counts?: boolean;
  /** Every row of the group, for its count and its dot. */
  rows: readonly OhboxRow[];
  /** The rows drawn now: the window's share, or all. */
  from: number;
  to: number;
  /** The window's index of the heading, and of the group's first row. Absent: the group is drawn whole. */
  headingIndex?: number;
  rowBase?: number;
  /** The heading is drawn (the window has reached it). */
  heading: boolean;
  /** The key of the list's one tab stop over every group (the open row, else the row that held it). */
  stopKey: string | null;
}

export function OhboxGroup({
  model,
  beside,
  displayOnly = false,
  counts = true,
  name,
  rows,
  from,
  to,
  headingIndex,
  rowBase,
  heading,
  stopKey,
}: OhboxGroupProps) {
  const t = useText("ohbox");
  const committedModel = useRef(model);
  useLayoutEffect(() => {
    committedModel.current = model;
  }, [model]);
  const rowKey = useLandingRowKey(useWritingIfMounted()?.composeLanding);
  const frame = useContext(FrameContext)?.api;
  const host = frame?.host;
  const reader = host?.features.reader;
  const scope = host?.session.scope ?? null;
  const newestFirst = useThreadOrder(scope)[0] === "top";
  const chipStored = useStoredSnapshot(mailboxChipKey(scope), () => readMailboxChip(scope), false);
  const mailboxChip = useDisplayChoice("mailboxChip", chipStored)[0];
  const canScreen = Boolean(
    (reader && reader !== NONE && reader.Screening) || (host && host.features.places.screener !== NONE),
  );
  const { visibleContact, showScreening, setContact } = useRowContact(model, beside, canScreen, displayOnly);
  const [menu, setMenu] = useState<{
    row: OhboxRow;
    at: { x: number; y: number };
    anchor: HTMLElement;
  } | null>(null);
  const onMenu: OhboxRowItemProps["onMenu"] = useCallback(
    (row, at, anchor) =>
      setMenu({ row, at, anchor: anchor.querySelector<HTMLElement>(".oh-row-open") ?? anchor }),
    [],
  );
  const routes = useHeldRowRoutes("ohbox");
  const windowOf = useMessageWindowOf();
  const look = useMemo(() => ({ mailboxChip }), [mailboxChip]);
  if (displayOnly && menu !== null) setMenu(null);
  const drawn = rows.slice(from, to);
  const hot = rows.some(model.rowUnread);
  return (
    <>
      {heading ? (
        <div className="ob-heading" data-index={headingIndex}>
          <GroupHeading count={counts ? String(rows.length) : undefined} hot={hot}>
            {name}
          </GroupHeading>
        </div>
      ) : null}
      {drawn.length > 0 ? (
        <RowSlice
          label={name}
          items={drawn}
          drawn={{ start: from, slot: (rowBase ?? 0) + from, total: rows.length }}
        >
          {(row, index, place) => (
            <OhboxRowItem
              key={rowKey(row.key)}
              model={model}
              committedModel={committedModel}
              newestFirst={newestFirst}
              beside={beside}
              look={look}
              row={row}
              index={rowBase === undefined ? undefined : index}
              place={counts ? place : undefined}
              stop={row.key === stopKey}
              pickPosition={name + " " + place!.at}
              onMenu={onMenu}
              routes={routes}
              windowOf={windowOf}
              onContact={canScreen && model.picked.size === 0 ? showScreening : undefined}
              words={t}
            />
          )}
        </RowSlice>
      ) : null}
      {visibleContact ? <Contact person={visibleContact} onClose={() => setContact(null)} /> : null}
      {!displayOnly && menu?.anchor.isConnected ? (
        <OhboxRowMenu
          model={model}
          row={menu.row}
          at={menu.at}
          anchor={menu.anchor}
          onClose={() => setMenu(null)}
          onScreen={
            canScreen && model.picked.size === 0 && !beside.words.sentTo(menu.row.openTarget)
              ? () => showScreening(menu.row.openTarget, menu.anchor)
              : undefined
          }
          onAsk={beside.askRow}
          canDelete={beside.canDelete?.(menu.row.openTarget.id) === true}
        />
      ) : null}
    </>
  );
}

function useRowContact(model: OhboxListModel, beside: OhboxBeside, canScreen: boolean, displayOnly: boolean) {
  const [contact, setContact] = useState<{ person: ContactOf; openId: string | undefined } | null>(null);
  const openId = model.selected?.id;
  const visibleContact =
    !displayOnly &&
    contact &&
    canScreen &&
    contact.openId === openId &&
    model.picked.size === 0 &&
    contact.person.anchor.isConnected
      ? contact.person
      : null;
  const showScreening = useStableCallback((letter: EngineMessage, anchor: HTMLElement) =>
    setContact({
      person: {
        messageId: letter.id,
        slot: `${letter.id} from`,
        name: beside.words.name(letter),
        displayName: letter.from.name,
        onSender: true,
        direct: true,
        address: letter.from.address,
        anchor,
      },
      openId,
    }),
  );
  if (contact !== null && visibleContact === null) setContact(null);
  return { visibleContact, showScreening, setContact };
}
