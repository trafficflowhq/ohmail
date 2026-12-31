/**
 * A FOLDER'S LIST: its name with the way to it (Folders, then each folder above it), how many letters it holds and the
 * list's menu, followed by its rows. A row's own menu moves its letter into another of the mailbox's
 * folders, where the seat hands the Move.
 * Empty, it says the folder holds nothing, or where a mailbox's own Junk is read; gone from the mail server, it says so
 * by name. Its field stands under the way, saying the folder's name: the words narrow what the device holds at once and
 * are asked of the whole folder.
 */
import { useRef, useState, type ReactNode } from "react";
import type { EngineMessage } from "@ohmail/wire";
import { useFolderModel, type FolderMove, type FolderToMoveInto } from "@ohmail/app-logic/folder";
import { folderLeafOf } from "@ohmail/app-logic/lists/folders";
import { useQuickState } from "@ohmail/app-logic/lists/quick-find";
import { Button, Empty, RefusalLine } from "@ohmail/ui/base";
import { ListHead, ListLine, MovePicker, type Way } from "@ohmail/ui/mail";
import { useFrame } from "../frame/commands.js";
import type { PaneProps } from "../frame/contract.js";
import { ProductSwitch } from "../frame/ProductSwitch.js";
import { routeOf } from "../frame/route.js";
import { LetterRows, ListColumn, ListMenu } from "../place-list/index.js";
import { drawnOf } from "../place-list/WindowRows.js";
import { useListFind } from "../place-list/QuickFind.js";
import { useCursorWindow } from "../place-list/cursor-window.js";
import { unreadIdsOf } from "../place-list/mark-all-read.js";
import { useText } from "../text/index.js";
import { JunkElsewhere } from "./JunkElsewhere.js";

import { MailSelectionFoot } from "../place-list/MailSelectionFoot.js";
import { useRowContact } from "../place-list/use-row-contact.js";
import { useMailRowSelection } from "../place-list/use-row-selection.js";

export function FolderList({ plan, route }: PaneProps) {
  const model = useFolderModel();
  return <FolderColumn key={model.folder?.id ?? ""} plan={plan} route={route} model={model} />;
}

function FolderColumn({
  plan,
  route,
  model,
}: Pick<PaneProps, "plan" | "route"> & {
  model: ReturnType<typeof useFolderModel>;
}) {
  const selection = useMailRowSelection(model.list, { plan, route });
  const contact = useRowContact();
  const t = useText("folder");
  const moveWord = useText("ohbox");
  const [asked, setAsked] = useState<{ folderId: string; id: string; at: HTMLElement } | null>(null);
  const [batchMoveAt, setBatchMoveAt] = useState<HTMLElement | null>(null);
  const { move, older } = model;
  const folderId = model.folder?.id;
  const letter =
    asked && asked.folderId === folderId ? model.list.rows.find((m) => m.id === asked.id) : undefined;
  if (asked && (letter === undefined || move === null)) setAsked(null);
  const { rows, cursor } = model.list;
  const selected = rows.findIndex((m) => m.id === cursor);
  /* The folder's own words: a changed filter makes the list another list, and nothing of the last
     one is held into it. The column remounts per folder, so a folder change needs no key here. */
  const { scroller, window } = useCursorWindow(rows, selected, cursor, useQuickState("folder").words);
  const visible = rows.slice(window.start, window.end);
  const find = useListFind("folder", rows.length, plan.device === "phone", {
    name: model.path.at(-1) ?? t("way.all"),
    pending: model.find.pending,
  });
  const junk = model.junkElsewhere && !find.filtering;
  /* The quiet status says the wait once, whichever read holds it: the search's or the older mail's. */
  const speaksOlder = find.filtering
    ? model.find.loading && rows.length === 0
    : Boolean(older?.available && !older.pending && older.error === null && older.loading);
  return (
    <ListColumn
      foot={
        <MailSelectionFoot
          selection={selection}
          verbs={model.list.verbs}
          moveToFolder={move ? setBatchMoveAt : undefined}
        />
      }
      head={<FolderHead model={model} dock={plan.rail === "dock"} field={find.field} />}
      plan={plan}
      cursor={cursor}
      scrollerRef={scroller}
    >
      {visible.length > 0 ? (
        <LetterRows
          verbs={model.list.verbs}
          folderMove
          selection={selection}
          contact={contact}
          label={model.path.at(-1) ?? t("way.all")}
          rows={visible}
          drawn={drawnOf(window, rows.length)}
          cursor={cursor}
          press={model.list.press}
          stamp={model.stamp}
          file={t("row.file")}
          spoken={(m) => (m.unread ? t("row.unread") : t("row.read"))}
          menuItems={
            move === null || folderId === undefined
              ? undefined
              : (m, { anchor }) => [
                  {
                    label: moveWord("actionMove"),
                    icon: "move",
                    onPress: () => setAsked({ folderId, id: m.id, at: anchor }),
                  },
                ]
          }
        />
      ) : null}
      {model.goneName !== null ? <Empty label={t("gone", { name: model.goneName })} announceLabel /> : null}
      {find.tail}
      {junk ? <JunkElsewhere /> : null}
      {!junk && !find.filtering && model.empty ? <Empty label={t("emptyTitle")} announceLabel /> : null}
      {model.loading ? <Empty label={t("loading")} /> : null}
      <div role="status" className="oh-vh">
        {speaksOlder ? moveWord("olderLoading") : null}
      </div>
      {find.filtering ? (
        <FolderFindMore find={model.find} shown={rows.length} />
      ) : junk ? null : (
        <FolderOlder older={older} junk={model.junk} />
      )}
      {move !== null && asked !== null && letter !== undefined ? (
        <FolderMoveAsk
          move={move}
          source={asked.folderId}
          letters={[letter]}
          at={asked.at}
          close={() => setAsked(null)}
        />
      ) : null}
      {batchMoveAt?.isConnected && move && folderId && selection.active ? (
        <FolderMoveAsk
          move={move}
          source={folderId}
          letters={rows.filter(({ id }) => selection.rowProps(id).picked)}
          at={batchMoveAt}
          close={() => setBatchMoveAt(null)}
          onMoved={selection.clear}
        />
      ) : null}
      {contact.card}
    </ListColumn>
  );
}

/* The control this press came from is replaced by the answer, taking the focused node with it: a keyboard that
   stood on the control moves onto the list's scroller first, so it never falls to the page. */
function focusScrollerOf(node: HTMLElement | null) {
  if (node?.contains(node.ownerDocument.activeElement))
    node.closest<HTMLElement>(".pl-scroll")?.focus({ preventScroll: true });
}

/* The same, as the find button's ref: when the last answer takes the button away, its cleanup hands the keyboard
   over. An ordinary rerender touches nothing. */
function findSeatRef(el: HTMLElement | null) {
  if (el === null) return undefined;
  return () => focusScrollerOf(el);
}

function FolderOlder({ older, junk }: Pick<ReturnType<typeof useFolderModel>, "older" | "junk">) {
  const olderWords = useText("ohbox");
  const seat = useRef<HTMLElement>(null);
  const setSeat = (el: HTMLElement | null) => {
    seat.current = el;
  };
  const load = () => {
    focusScrollerOf(seat.current);
    older?.loadMore();
  };
  return (
    <>
      {older?.available && !older.pending ? (
        older.error !== null ? (
          <RefusalLine ref={setSeat} way={{ label: olderWords("olderRetry"), onPress: load }}>
            {olderWords("olderFailed", { reason: older.error })}
          </RefusalLine>
        ) : older.loading ? (
          <p aria-hidden="true">{olderWords("olderLoading")}</p>
        ) : (
          <>
            {older.items.length > 0 ? (
              <ListLine fine>{olderWords("olderShowing", { count: older.items.length })}</ListLine>
            ) : null}
            {older.exhausted ? (
              junk ? null : (
                <ListLine fine>{olderWords("olderEnd")}</ListLine>
              )
            ) : (
              <Button ref={setSeat} kind="quiet" onPress={load}>
                {olderWords("olderAction")}
              </Button>
            )}
          </>
        )
      ) : null}
    </>
  );
}

/** Under the list's words, past what they found so far: the server is still asked, or a press asks for more. */
function FolderFindMore({ find, shown }: { find: ReturnType<typeof useFolderModel>["find"]; shown: number }) {
  const olderWords = useText("ohbox");
  if (find.loading && shown === 0) return null;
  if (find.more === null) return null;
  return (
    <Button ref={findSeatRef} kind="quiet" busy={find.loading} onPress={find.more}>
      {find.loading ? olderWords("olderLoading") : olderWords("olderAction")}
    </Button>
  );
}

function FolderHead({
  model,
  dock,
  field,
}: {
  model: ReturnType<typeof useFolderModel>;
  dock: boolean;
  field: ReactNode;
}) {
  const t = useText("folder");
  const leaf = model.path.at(-1) ?? "";
  /* Where it lives: Folders, then each folder above it. Folders opens the fold of every folder once the rail has
     one; until then it is said, not pressed. */
  const way: Way | undefined =
    model.folder !== null
      ? {
          parts: [
            { label: t("way.all") },
            ...model.way.map((part) =>
              part.open ? { label: part.label, onPress: part.open } : { label: part.label },
            ),
          ],
          title: [t("way.all"), ...model.path].join(" / "),
          more: { label: "…" },
        }
      : undefined;
  return (
    <ListHead
      title={model.goneName ?? leaf}
      hot={model.fresh.some((m) => m.unread)}
      lead={dock ? <ProductSwitch kind="round" /> : undefined}
      way={way}
      count={
        model.count !== undefined && model.count > 0 ? t("metaCount", { count: model.count }) : undefined
      }
      aside={<ListMenu label={t("list.menu")} mail unread={unreadIdsOf(model.list.rows)} />}
      below={field}
    />
  );
}

/** The ask's offers, built once: letters of one mailbox and one path read the folders once; mixed sources keep
 * the walk, offering only what every source lists, disabled where any one says so. */
function offerFolders(move: FolderMove, letters: readonly EngineMessage[]): readonly FolderToMoveInto[] {
  const first = letters[0];
  if (first === undefined) return [];
  if (letters.every(({ mailboxId, folder }) => mailboxId === first.mailboxId && folder === first.folder))
    return move.into(first);
  const choices = letters.map((letter) => new Map(move.into(letter).map((to) => [to.folder.id, to])));
  return [...(choices[0]?.values() ?? [])].flatMap((to) => {
    if (choices.some((row) => !row.has(to.folder.id))) return [];
    return [{ ...to, disabled: choices.some((row) => row.get(to.folder.id)?.disabled === true) }];
  });
}

/** Move, at the row's menu: the folders of the letter's own mailbox it may go to; one press sends one move. */
function FolderMoveAsk({
  move,
  source,
  letters,
  at,
  close,
  onMoved,
}: {
  move: FolderMove;
  source: string;
  letters: readonly EngineMessage[];
  at: HTMLElement;
  close: () => void;
  onMoved?: () => void;
}) {
  const t = useText("folder");
  const { host } = useFrame();
  const offered = offerFolders(move, letters);
  return (
    <MovePicker
      open
      onClose={close}
      anchor={at}
      label={t("move.title")}
      title={t("move.title")}
      places={[]}
      folders={offered.map(({ folder, disabled }) => ({
        id: folder.id,
        name: folderLeafOf(folder.name),
        path: folder.name,
        disabled,
      }))}
      onMove={(id) => {
        const to = offered.find(({ folder }) => folder.id === id);
        close();
        const route = routeOf(host.device.address.read());
        if (route.place !== "folder" || route.sub !== source || to === undefined || to.disabled) return;
        for (const letter of letters) move.send(source, letter, to.folder);
        onMoved?.();
      }}
    />
  );
}
