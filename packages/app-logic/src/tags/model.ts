/**
 * TAGS' MODEL. With a tag named, the letters carrying it across every place, newest first, read in place, with its
 * Rename and Delete. With none (the place's own address, `#/tag`), every tag as a group that shuts and opens, in
 * account order. A tag is ohmail's own row: Delete takes it off its letters, which stay where they are.
 */
import { useQuickLetters, useFiltering } from "../lists/quick-find.js";
import { useStableCallback } from "../press/stable-callback.js";
import { countWhen, listSurface, saysEmpty } from "@ohmail/client-engine";
import type { EngineMessage, TagEntity as TagDTO } from "@ohmail/wire";
import { createContext, useContext, useMemo, useState } from "react";
import { labelIdsOf } from "../text/format.js";
import { displayNameKey } from "../text/label-key.js";
import { newestFirst, usePlaceList, type PlaceList, type PlaceListInput } from "../place-list/place-list.js";

export interface TagsInput extends Omit<PlaceListInput, "rows"> {
  readonly tags: readonly TagDTO[];
  /** The letters that carry any tag. */
  readonly messages: readonly EngineMessage[];
  /** The tag the place shows (the route's), or none: every tag. */
  readonly tagId: string | null;
  readonly settled: boolean;
  readonly owed: boolean;
  readonly stamp: (iso: string) => string;
  /** The tag's own two verbs, through the seat's path. */
  readonly rename: (tagId: string, name: string) => void;
  readonly remove: (tagId: string) => void;
}

export interface TagGroup {
  readonly tag: TagDTO;
  readonly rows: readonly EngineMessage[];
  readonly shut: boolean;
}

/** What a new name for a tag is: a name to save, nothing to do, or another tag's. */
export type RenameAnswer =
  { kind: "save"; name: string } | { kind: "same" } | { kind: "empty" } | { kind: "taken"; name: string };

export function judgeTagName(tags: readonly TagDTO[], tagId: string, draft: string): RenameAnswer {
  const name = draft.trim().replace(/\s+/g, " ");
  const key = displayNameKey(name.toLowerCase());
  if (!key) return { kind: "empty" };
  const now = tags.find((tag) => tag.id === tagId)?.name;
  // An imported name may hold two spaces: a draft nobody changed is still the name it has.
  if (now === name || now === draft) return { kind: "same" };
  // Lower-case without the locale: a Turkish-default device would spell "I" as a dotless ı and miss the duplicate.
  // displayNameKey folds to the NFC name the picker shows and drops invisible breaks: they read as nothing.
  const other = tags.find((tag) => tag.id !== tagId && displayNameKey(tag.name.toLowerCase()) === key);
  return other ? { kind: "taken", name: other.name } : { kind: "save", name };
}

export interface TagsModel {
  readonly list: PlaceList;
  /** The tag shown, or null for every tag (or a tag that is gone). */
  readonly tag: TagDTO | null;
  /** The route named a tag that is not there. */
  readonly gone: boolean;
  /** Every tag, by name, each with its letters, in account order; only where no tag is named. */
  readonly groups: readonly TagGroup[];
  readonly toggle: (tagId: string) => void;
  readonly count: number | undefined;
  readonly loading: boolean;
  readonly empty: boolean;
  readonly stamp: (iso: string) => string;
  readonly tagsOf: (m: EngineMessage) => readonly TagDTO[];
  /** Every letter carrying the tag, however the find field narrows the list — the number a delete names. */
  readonly countOf: (tagId: string) => number;
  readonly judge: (tagId: string, draft: string) => RenameAnswer;
  readonly rename: (tagId: string, name: string) => void;
  readonly remove: (tagId: string) => void;
}

// Older local rows can lack a creation time. Give them a stable place before dated tags.
function tagCreatedAt(tag: TagDTO): number {
  const time = Date.parse(tag.createdAt ?? "");
  return Number.isNaN(time) ? -Infinity : time;
}

export function compareTagOrder(a: TagDTO, b: TagDTO): number {
  return tagCreatedAt(a) - tagCreatedAt(b) || a.id.localeCompare(b.id);
}

/** A letter's label ids with repeats removed, first occurrence order kept — the engine reads labels as a set. */
export function distinctLabelIds(m: EngineMessage): readonly string[] {
  const ids = labelIdsOf(m);
  return ids.length < 2 ? ids : [...new Set(ids)];
}

export function useTagsList(input: TagsInput): TagsModel {
  const { tags, tagId, settled, owed } = input;
  const filtering = useFiltering("tags");
  const tagged = useMemo(
    () => (tagId === null ? input.messages : input.messages.filter((m) => labelIdsOf(m).includes(tagId))),
    [input.messages, tagId],
  );
  const sorted = useMemo(() => [...tagged].sort(newestFirst), [tagged]);
  const messages = useQuickLetters("tags", sorted);
  const [shut, setShut] = useState<ReadonlySet<string>>(() => new Set());
  const ordered = useMemo(() => [...tags].sort(compareTagOrder), [tags]);
  const tag = tagId === null ? null : (tags.find((x) => x.id === tagId) ?? null);
  // A tag that disappears during this visit is gone even while mail is catching up.
  const [seenId, setSeenId] = useState(tag?.id ?? null);
  if (tag !== null && seenId !== tag.id) setSeenId(tag.id);
  if (tag === null && seenId !== null && seenId !== tagId) setSeenId(null);
  const carrying = useMemo(() => {
    const of = new Map<string, EngineMessage[]>();
    /* `sorted` above is already newest first; filtering keeps that order, so no second sort is needed. */
    for (const m of messages) {
      for (const id of distinctLabelIds(m)) {
        const rows = of.get(id) ?? [];
        rows.push(m);
        of.set(id, rows);
      }
    }
    return of;
  }, [messages]);
  const groups = useMemo<readonly TagGroup[]>(
    () =>
      tagId !== null
        ? []
        : ordered
            .map((x) => ({ tag: x, rows: carrying.get(x.id) ?? [], shut: shut.has(x.id) }))
            .filter((group) => !filtering || group.rows.length > 0),
    [tagId, ordered, carrying, shut, filtering],
  );
  const rows = useMemo(
    () => (tag !== null ? (carrying.get(tag.id) ?? []) : groups.flatMap((g) => (g.shut ? [] : g.rows))),
    [tag, carrying, groups],
  );
  const list = usePlaceList({ ...input, rows, arrival: filtering ? "rest" : input.arrival });
  const toggle = useStableCallback((id: string) => {
    setShut((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  });
  const tagsById = useMemo(() => new Map(tags.map((x) => [x.id, x])), [tags]);
  const tagsOf = useStableCallback((m: EngineMessage) =>
    distinctLabelIds(m)
      .map((id) => tagsById.get(id))
      .filter((x): x is TagDTO => x !== undefined),
  );
  /* The count before a delete names every letter carrying the tag, as the side bar counts, whatever the find
     field narrows; a letter without labels carries none. */
  const whole = useMemo(() => {
    const of = new Map<string, number>();
    for (const m of input.messages)
      for (const id of distinctLabelIds(m)) {
        of.set(id, (of.get(id) ?? 0) + 1);
      }
    return of;
  }, [input.messages]);
  const countOf = useStableCallback((id: string) => whole.get(id) ?? 0);
  const judge = useStableCallback((id: string, draft: string) => judgeTagName(tags, id, draft));
  const facts = { settled, count: tagId === null ? tags.length : rows.length, pending: owed };
  const surface = listSurface(facts);
  const gone = tagId !== null && tag === null && (seenId === tagId || saysEmpty(surface));
  return {
    list,
    tag,
    gone,
    groups,
    toggle,
    count: countWhen(facts, facts.count),
    loading: !gone && (surface === "skeleton" || surface === "pending"),
    empty: saysEmpty(surface),
    stamp: input.stamp,
    tagsOf,
    countOf,
    judge,
    rename: input.rename,
    remove: input.remove,
  };
}

export const TagsModelContext = createContext<TagsModel | null>(null);

export function useTagsModel(): TagsModel {
  const model = useContext(TagsModelContext);
  if (model === null) throw new Error("Tags was drawn with no model above it (TagsModelContext)");
  return model;
}
