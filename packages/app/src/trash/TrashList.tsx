import { MailRow } from "../place-list/MailRowMenu.js";
/**
 * TRASH'S LIST: what ohmail deleted, each row with when and where Restore puts it, the cursor's row marked; under it,
 * the mail server's own Trash, read-only, in each of its states (a failure is said with a way to ask again, never
 * drawn as empty; an empty one says its count of nothing in its heading, with no sentence under it). Its field stands
 * under the title as every list's does: the words narrow what is read at once and are asked of all of Trash.
 */
import { trashLiveKeyOf, useTrashModel, type TrashModel } from "@ohmail/app-logic/trash";
import { displayAddressee } from "@ohmail/app-logic/text/idn";
import { Button, Empty, RefusalLine } from "@ohmail/ui/base";
import { GroupHeading, ListHead, ListLine } from "@ohmail/ui/mail";
import { useQuickState } from "@ohmail/app-logic/lists/quick-find";
import type { PaneProps } from "../frame/contract.js";
import { ProductSwitch } from "../frame/ProductSwitch.js";
import { ListColumn, ListMenu } from "../place-list/index.js";
import { useListFind } from "../place-list/QuickFind.js";
import { useRef, type RefObject } from "react";
import { WindowRows } from "../place-list/WindowRows.js";
import { OneStop } from "../place-list/list-stop.js";
import { useText, type Text } from "../text/index.js";

import { LettersActions } from "../place-list/MailSelectionFoot.js";
import { SelectionFoot } from "../place-list/SelectionFoot.js";
import { listHasKeys, useRowSelection } from "../place-list/use-row-selection.js";
import "./trash.css";

export function TrashList({ plan, route }: PaneProps) {
  const model = useTrashModel();
  const t = useText("trash");
  const { page, rows } = model;
  const { words } = useQuickState("trash");
  /* The mail server's own Trash is Trash too: the rows the words find there count, read-only and out of the selection,
     and while its read is still out nothing is said to match nothing. */
  const liveFinding = model.find.filtering && model.live.shown;
  const liveFound = liveFinding ? model.live.rows.length : 0;
  const liveDue = liveFinding && (model.live.state.state === "loading" || model.live.olderLoading);
  const find = useListFind("trash", rows.length + liveFound, plan.device === "phone", {
    pending: model.find.pending || liveDue,
  });
  const selection = useRowSelection(rows, {
    cursor: model.cursor,
    moveTo: model.walk.select,
    keys: listHasKeys({ plan, route }),
  });
  const restore = () => {
    const ids = new Set(selection.ids);
    if (model.restoreMany?.(rows.filter(({ id }) => ids.has(id)))) selection.clear();
  };
  const foot = (
    <SelectionFoot selection={selection}>
      <LettersActions
        selection={selection}
        verbs={[{ id: "restore", label: t("restore"), icon: "history", onPress: restore }]}
      />
    </SelectionFoot>
  );
  const scroller = useRef<HTMLDivElement>(null);
  const head = (
    <ListHead
      title={t("title")}
      lead={plan.rail === "dock" ? <ProductSwitch kind="round" /> : undefined}
      aside={<ListMenu label={t("listMenu")} mail />}
      below={find.field}
    />
  );
  return (
    <ListColumn foot={foot} head={head} plan={plan} cursor={model.cursor} scrollerRef={scroller}>
      <OneStop>
        {!page.available ? <Empty label={t("unavailable")} /> : null}
        {rows.length > 0 ? (
          <WindowRows
            label={t("title")}
            scroller={scroller}
            items={rows}
            idOf={(row) => row.id}
            cursor={model.cursor}
            listKey={words}
          >
            {(r, index, _place, stop) => {
              const open = model.cursor === r.id;
              const pick = selection.rowProps(r.id);
              const who = displayAddressee(r.from.name, r.from.address);
              const deleted = r.trashedAt ? t("deletedAt", { when: model.stamp(r.trashedAt) }) : undefined;
              const to = model.placeOf(r.restoreTo || "INBOX");
              /* Where Restore puts it, as the design writes it: the arrow back, then the place (a sign, the same in
                 every language; the place is the person's own word for it). */
              const back = `← ${to}`;
              return (
                <MailRow
                  key={r.id}
                  messageId={r.id}
                  {...pick}
                  who={who}
                  address={r.from.address}
                  people={[{ name: who, address: r.from.address }]}
                  subject={r.subject}
                  preview={r.snippet ?? undefined}
                  when={deleted}
                  where={back}
                  open={open}
                  onOpen={() => model.open(r.id)}
                  menuItems={() => [
                    { label: t("restore"), icon: "history", onPress: () => model.restore(r) },
                  ]}
                  listing={{
                    name: r.subject ? `${who}: ${r.subject}` : who,
                    spoken: [deleted, to].filter(Boolean).join(", "),
                    selected: selection.ids.length ? pick.picked === true : open,
                    stop,
                    place: { at: index + 1, of: rows.length },
                  }}
                  mark={{ id: r.id, index }}
                />
              );
            }}
          </WindowRows>
        ) : null}
        {/* A failed read with the server's own sentence says it; with none, the way to ask again stands alone. */}
        {page.available && page.error !== null && page.error !== "" ? (
          <RefusalLine way={{ label: t("liveRetry"), onPress: page.loadMore }}>{page.error}</RefusalLine>
        ) : null}
        {page.available && page.error === "" ? (
          <Button kind="quiet" onPress={page.loadMore}>
            {t("liveRetry")}
          </Button>
        ) : null}
        {find.tail}
        {!find.filtering && model.deletedEmpty ? <Empty label={t("emptyTitle")} /> : null}
        {page.available && (find.filtering ? model.find.loading : page.loading) && rows.length === 0 ? (
          <div role="status" aria-busy="true" />
        ) : null}
        {find.filtering ? (
          <TrashFindMore model={model} t={t} />
        ) : page.available && !page.exhausted && page.items.length > 0 && page.error === null ? (
          <Button kind="quiet" disabled={page.loading} onPress={page.loadMore}>
            {page.loading ? t("liveOlderLoading") : t("liveOlder")}
          </Button>
        ) : null}
        {model.live.shown && !(find.filtering && model.live.rows.length === 0) ? (
          <LiveSection scroller={scroller} model={model} t={t} />
        ) : null}
      </OneStop>
    </ListColumn>
  );
}

/** Under the list's words, past what they found so far: the server is still asked, or a press asks for more. */
function TrashFindMore({ model, t }: { model: TrashModel; t: Text }) {
  const { find, rows } = model;
  if (find.more === null || (find.loading && rows.length === 0)) return null;
  return (
    <Button kind="quiet" disabled={find.loading} onPress={find.more}>
      {find.loading ? t("liveOlderLoading") : t("liveOlder")}
    </Button>
  );
}

/** The mail server's own Trash: rows with no verb, or the one sentence its state is. */
function LiveSection({
  model,
  t,
  scroller,
}: {
  model: TrashModel;
  t: Text;
  scroller: RefObject<HTMLDivElement | null>;
}) {
  const { live } = model;
  const said: Record<Exclude<typeof live.state.state, "rows">, string> = {
    loading: t("liveLoading"),
    failed: t("liveFailed"),
    unavailable: t("liveUnavailable"),
    read_limited: t("liveReadLimited"),
    more_to_read: t("liveOlder"),
    empty: t("liveEmpty"),
  };
  const state = live.state.state;
  const { words } = useQuickState("trash");
  return (
    <section className="trash-provider" aria-label={t("liveHead")}>
      {/* A count only once the last page is read: with older rows to read, the heading says no number. */}
      <GroupHeading
        count={
          model.find.filtering
            ? String(live.rows.length)
            : live.count === undefined
              ? undefined
              : String(live.count)
        }
        tag={t("liveReadOnlyTag")}
      >
        {t("liveHead")}
      </GroupHeading>
      {state === "rows" ? (
        <WindowRows
          label={t("liveHead")}
          scroller={scroller}
          items={live.rows}
          idOf={trashLiveKeyOf}
          cursor={model.cursor}
          listKey={words}
        >
          {(i, index, _place, stop) => {
            const key = trashLiveKeyOf(i);
            const who = displayAddressee(i.from.name, i.from.address);
            const open = model.cursor === key;
            return (
              <MailRow
                key={key}
                who={who}
                address={i.from.address}
                people={[{ name: who, address: i.from.address }]}
                subject={i.subject}
                when={i.date ? model.stamp(i.date) : undefined}
                where={t("liveOrigin")}
                open={open}
                onOpen={() => model.open(key)}
                listing={{
                  name: i.subject ? `${who}: ${i.subject}` : who,
                  spoken: t("liveOrigin"),
                  selected: open,
                  stop,
                  place: { at: index + 1, of: live.rows.length },
                }}
                mark={{ id: key, index }}
              />
            );
          }}
        </WindowRows>
      ) : state === "failed" ? (
        <RefusalLine way={{ label: t("liveRetry"), onPress: live.reload }}>{said.failed}</RefusalLine>
      ) : state === "empty" ? null : (
        <Empty label={said[state]} />
      )}
      {state === "rows"
        ? live.mailboxes
            .filter((mailbox) => mailbox.window !== "ok")
            .map((mailbox) => (
              <ListLine fine key={mailbox.id}>
                {t(mailbox.window === "no_trash_folder" ? "liveNoFolder" : "liveUnreachable", {
                  address: mailbox.address,
                })}
              </ListLine>
            ))
        : null}
      {live.nextCursor !== null && (state === "rows" || state === "more_to_read") ? (
        <Button kind="quiet" disabled={live.olderLoading} onPress={live.loadOlder}>
          {live.olderLoading ? t("liveOlderLoading") : t("liveOlder")}
        </Button>
      ) : null}
    </section>
  );
}
