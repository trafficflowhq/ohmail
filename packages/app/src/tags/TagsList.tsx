/**
 * TAGS' LIST. One tag: its letters across every place, read in place, with Rename and Delete in the list's menu.
 * Every tag (no tag named): each tag a group that shuts and opens, its letters under it.
 */
import { RowPlaceMenu } from "../reader/actions/RowPlaceMenu.js";
import { useListFind } from "../place-list/QuickFind.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { useListWindow } from "@ohmail/app-logic/lists";
import { useFiltering, useQuickState } from "@ohmail/app-logic/lists/quick-find";
import { useTagsModel, type TagGroup, type TagsModel } from "@ohmail/app-logic/tags";
import { Empty } from "@ohmail/ui/base";
import { GroupHeading, ListHead } from "@ohmail/ui/mail";
import type { PaneProps } from "../frame/contract.js";
import { useFrame } from "../frame/index.js";
import { ProductSwitch } from "../frame/ProductSwitch.js";
import { LetterRows, ListColumn, ListMenu, usePlaceLabel } from "../place-list/index.js";
import { OneStop } from "../place-list/list-stop.js";
import { drawnOf } from "../place-list/WindowRows.js";
import { useText, type Text } from "../text/index.js";
import { unreadIdsOf } from "../place-list/mark-all-read.js";
import { TagDelete, TagRename } from "./TagAsks.js";

import { MailSelectionFoot } from "../place-list/MailSelectionFoot.js";
import { useRowContact, type RowContact } from "../place-list/use-row-contact.js";
import { useMailRowSelection, type RowSelection } from "../place-list/use-row-selection.js";

export function TagsList({ plan, route }: PaneProps) {
  const model = useTagsModel();
  return <TagsColumn key={model.tag?.id ?? ""} plan={plan} route={route} model={model} />;
}

/** The cursor's slot in the window's index space: the letters, with each tag's heading above them. */
function tagIndexOf(
  rows: readonly { readonly id: string }[],
  groups: readonly TagGroup[],
  cursor: string | null,
): number {
  let index = cursor === null ? -1 : rows.findIndex((row) => row.id === cursor);
  if (index >= 0) {
    let next = 0;
    for (const group of groups) {
      index++;
      next += 1 + (group.shut ? 0 : group.rows.length);
      if (index < next) break;
    }
  }
  return index;
}

/** Distinct letter ids across every tag group, open or shut: a closed group still matches. */
function matchingTagIds(groups: readonly TagGroup[]): ReadonlySet<string> {
  const seen = new Set<string>();
  for (const group of groups) for (const row of group.rows) seen.add(row.id);
  return seen;
}

function TagsColumn({ plan, route, model }: Pick<PaneProps, "plan" | "route"> & { model: TagsModel }) {
  const scroller = useRef<HTMLDivElement>(null);
  const { rows, cursor } = model.list;
  const selection = useMailRowSelection(model.list, { plan, route });
  // While the letter is open its reader already owns the Screening key.
  const selected =
    model.list.openId === null && !selection.active
      ? rows.find((row) => row.id === model.list.walk.menuTarget)
      : undefined;
  const filtering = useFiltering("tags");
  // A closed group keeps its matches: count distinct letter ids across every group.
  const matched = useMemo(
    () => (model.tag === null && filtering ? matchingTagIds(model.groups).size : rows.length),
    [filtering, model.groups, model.tag, rows.length],
  );
  const find = useListFind("tags", matched, plan.device === "phone");
  const contact = useRowContact();
  // Each heading takes one measured slot, even when the group is closed.
  const count = rows.length + model.groups.length;
  const index = tagIndexOf(rows, model.groups, cursor);
  const win = useListWindow({
    scrollerRef: scroller,
    count,
    cursor: cursor === null ? undefined : { id: cursor, index },
    listKey: useQuickState("tags").words,
  });
  const { commands } = useFrame();
  const t = useText("tags");
  const newTag = useText("rail")("tagNew");
  const [asked, setAsked] = useState<"rename" | "delete" | null>(null);
  const menuAt = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (model.gone) commands.go({ place: "ohbox", open: null }, { replace: true });
  }, [commands, model.gone]);
  if (model.gone) return null;
  const tag = model.tag;
  const head = (
    <ListHead
      title={tag?.name ?? t("title")}
      hot={model.list.rows.some((m) => m.unread)}
      lead={plan.rail === "dock" ? <ProductSwitch kind="round" /> : undefined}
      count={
        tag !== null && model.count !== undefined && model.count > 0
          ? t("count.letters", { count: model.count })
          : undefined
      }
      below={
        tag !== null && asked === "rename" ? (
          <TagRename
            tag={tag}
            model={model}
            close={() => {
              setAsked(null);
              menuAt.current?.focus({ preventScroll: true });
            }}
          />
        ) : (
          find.field
        )
      }
      aside={
        <ListMenu
          label={t("list.menu")}
          anchorRef={menuAt}
          mail
          unread={unreadIdsOf(model.list.rows)}
          items={
            tag !== null
              ? [
                  {
                    label: t("menu.rename"),
                    icon: "write",
                    apart: true,
                    onPress: () => setAsked("rename"),
                  },
                  { label: t("menu.delete"), icon: "trash", onPress: () => setAsked("delete") },
                ]
              : [
                  {
                    label: newTag,
                    icon: "plus",
                    apart: true,
                    onPress: () => commands.go({ place: "settings", sub: "tags" }),
                  },
                ]
          }
        />
      }
    />
  );
  return (
    <ListColumn
      head={head}
      foot={<MailSelectionFoot selection={selection} verbs={model.list.verbs} />}
      plan={plan}
      cursor={model.list.cursor}
      scrollerRef={scroller}
      manualScrollAnchor={win.end - win.start < count}
    >
      {tag !== null ? (
        <OneTag model={model} t={t} win={win} selection={selection} contact={contact} />
      ) : (
        <EveryTag win={win} model={model} t={t} selection={selection} contact={contact} />
      )}
      {model.loading ? <Empty label={t("loading")} /> : null}
      {find.tail}
      {!find.filtering && model.empty ? (
        <Empty announceLabel label={tag === null ? t("empty.none") : t("empty.tag")} />
      ) : null}
      {tag !== null && asked === "delete" ? (
        <TagDelete tag={tag} model={model} close={() => setAsked(null)} />
      ) : null}
      {selected && contact.screen(selected) ? (
        <RowPlaceMenu key={selected.id} letter={selected} scroller={scroller} />
      ) : null}
      {contact.card}
    </ListColumn>
  );
}

type TagRowsProps = { model: TagsModel; t: Text; selection: RowSelection; contact: RowContact };
function OneTag({
  model,
  t,
  win,
  selection,
  contact,
}: TagRowsProps & { win: ReturnType<typeof useListWindow> }) {
  const place = usePlaceLabel();
  if (model.list.rows.length === 0) return null;
  return (
    <LetterRows
      verbs={model.list.verbs}
      selection={selection}
      contact={contact}
      label={model.tag?.name ?? t("title")}
      rows={model.list.rows.slice(win.start, win.end)}
      drawn={drawnOf(win, model.list.rows.length)}
      where={(message) => place(message.physicalFolder ?? message.folder)}
      cursor={model.list.cursor}
      press={model.list.press}
      stamp={model.stamp}
      file={t("row.file")}
      spoken={(m) => (m.unread ? t("row.unread") : t("row.read"))}
    />
  );
}

function EveryTag({
  model,
  t,
  selection,
  contact,
  win,
}: TagRowsProps & { win: ReturnType<typeof useListWindow> }) {
  const place = usePlaceLabel();
  let next = 0;
  return (
    <OneStop>
      <div aria-hidden data-window-top="" style={{ height: win.padTop }} />
      {model.groups.map((g) => {
        const heading = next;
        const base = heading + 1;
        next = base + (g.shut ? 0 : g.rows.length);
        if (next <= win.start || heading >= win.end) return null;
        const start = Math.max(base, win.start);
        const end = Math.min(next, win.end);
        return (
          <section key={g.tag.id} aria-label={g.tag.name}>
            {heading >= win.start ? (
              <div data-index={heading}>
                <GroupHeading
                  count={model.count === undefined ? undefined : String(g.rows.length)}
                  expanded={!g.shut}
                  onPress={() => model.toggle(g.tag.id)}
                >
                  {g.tag.name}
                </GroupHeading>
              </div>
            ) : null}
            {start < end ? (
              <LetterRows
                verbs={model.list.verbs}
                selection={selection}
                contact={contact}
                label={g.tag.name}
                rows={g.rows.slice(start - base, end - base)}
                drawn={{ slot: start, start: start - base, total: g.rows.length }}
                where={(message) => place(message.physicalFolder ?? message.folder)}
                cursor={model.list.cursor}
                press={model.list.press}
                stamp={model.stamp}
                file={t("row.file")}
                spoken={(m) => (m.unread ? t("row.unread") : t("row.read"))}
              />
            ) : null}
          </section>
        );
      })}
      {win.padBottom > 0 ? <div aria-hidden style={{ height: win.padBottom }} /> : null}
    </OneStop>
  );
}
