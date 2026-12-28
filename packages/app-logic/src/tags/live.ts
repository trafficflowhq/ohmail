/**
 * TAGS, LIVE: what Tags' seat calls once (`packages/app/src/tags/Seat.tsx`). The tag the route names (none: every
 * tag), the letters that carry a tag as the ground presents them, and a tag's own two verbs, Rename and Delete,
 * each said once through the seam as the old shell said it (`../press/tag-verbs.ts`).
 */
import { useMemo } from "react";
import type { EngineMessage, TagDTO } from "@ohmail/wire";
import { countWhen } from "@ohmail/client-engine";
import { atStamp, useDerivedVersion, useEngine } from "../engine/context.js";
import { useMailState } from "../mail-state/mail-state-binding.js";
import type { PlaceLiveArgs } from "../lists/place-live.js";
import { usePlaceListFeed, usePlaceListKeys, type PlaceListLiveOwn } from "../place-list/live.js";
import { deleteTag, renameTag } from "../press/tag-verbs.js";
import { useStableCallback } from "../press/stable-callback.js";
import { usePresented } from "../reading/presented-mirror.js";
import { useDayClock } from "../session/day-clock.js";
import { labelIdsOf, stampOver } from "../text/format.js";
import { compareTagOrder, distinctLabelIds, useTagsList, type TagsModel } from "./model.js";

/** What only Tags' seat can read. */
export interface TagsLiveOwn extends PlaceListLiveOwn {
  /** The zone the reader's clock runs in. */
  readonly zone: string;
}

export function useTagsLive(
  args: PlaceLiveArgs,
  own: TagsLiveOwn,
): TagsModel & { readonly tags: readonly TagDTO[] } {
  const presented = usePresented(); // throws where no ground stands above
  const derived = useDerivedVersion();
  const now = useDayClock(null, own.zone);
  /* Every letter that carries a tag, as the lists present them: a tag is a lens over every place. */
  const messages = useMemo(
    () =>
      atStamp(
        derived,
        presented.list<EngineMessage>("message").filter((m) => labelIdsOf(m).length > 0),
      ),
    [presented, derived],
  );
  const feed = usePlaceListFeed(args, own, messages);
  const { press } = args;
  const cx = { press, t: own.words, tags: feed.tags };
  const model = useTagsList({
    ...feed.list,
    walk: { ...feed.list.walk, replacePreview: (id) => args.commands.open(id, "replace") },
    arrival: args.route.sub === null ? "rest" : "first",
    tags: feed.tags,
    messages,
    tagId: args.route.sub,
    settled: feed.settled,
    owed: feed.owed,
    stamp: useMemo(() => stampOver(now), [now]),
    rename: useStableCallback((tagId: string, name: string) => renameTag(cx, tagId, name)),
    remove: useStableCallback((tagId: string) => deleteTag(cx, tagId)),
  });
  usePlaceListKeys(model.list, own);
  return { ...model, tags: feed.tags };
}

/**
 * What the rail's Tags group draws for the frame's life, off the ground alone: every tag in account order, and how many
 * letters carry each, as the lists present them. `mayCount` says whether those counts may be stated: withheld while the
 * mirror has not settled or something is owed, the very rule the rail counts of the streams state under.
 */
export function useTagsRailLive(): {
  readonly tags: readonly { readonly tag: TagDTO; readonly count: number }[];
  readonly mayCount: boolean;
} {
  const engine = useEngine();
  const presented = usePresented(); // throws where no ground stands above
  const derived = useDerivedVersion();
  const { state } = useMailState();
  const result = useMemo(() => {
    const carrying = new Map<string, number>();
    /* A row held without its labels (an older mirror's, as the engine's shadow reads it) carries none: the group is
       drawn at every place, and one such row must not take the frame down with it. */
    for (const m of presented.list<EngineMessage>("message"))
      for (const id of distinctLabelIds(m)) carrying.set(id, (carrying.get(id) ?? 0) + 1);
    // Match the account's tag list even when sync or the reopened mirror delivers rows in another order.
    const tags = [...engine.read().list<TagDTO>("tag")].sort(compareTagOrder);
    return atStamp(derived, { tags: tags.map((tag) => ({ tag, count: carrying.get(tag.id) ?? 0 })) });
  }, [engine, presented, derived]);
  return {
    tags: result.tags,
    mayCount:
      countWhen({ settled: state.settled, pending: state.owed, count: result.tags.length }, true) === true,
  };
}
