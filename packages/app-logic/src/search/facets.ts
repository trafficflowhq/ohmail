/**
 * THE FACETS: who sent it, where it is, with files. The store's once its summary lands — counts over the WHOLE match
 * set — else the device's own, counted over what is on screen. What is pressed narrows the device's first paint here
 * and goes to the store, each as its own filter.
 */
import type { EngineMessage } from "@ohmail/wire";
import { useEffect, useState } from "react";
import { searchConversationKeyOf } from "@ohmail/client-engine";
import type {
  OhmailEngine,
  SearchHit,
  ServerSearchFacets,
  ServerSearchFilters,
  StoreSearchMeta,
} from "@ohmail/client-engine";
import { displayAddress } from "../text/idn.js";
import { displayNameKey } from "../text/label-key.js";
import type { Translator } from "../text/translator.js";
import type { DevicePaint } from "./local-pass.js";
import { folderKeyOf, folderPicks, useSearchPlaceInventory } from "./place-inventory.js";
import type { StorePass } from "./store-pass.js";
import type { SearchFacetGroup, SearchFacetItem, SearchFacetPick, SearchListInput } from "./types.js";

/** The pressed facet: its group, the key it is shown under, and the store's own key for it where the store named one. */
export interface Filter {
  group: "folder" | "from" | "tag" | "refine";
  /** A folder's key, a sender as named, or the files' words. */
  label: string;
  /** The store's own key for this facet — the stored folder path or the sender address. */
  raw?: string;
  /** A Place picked before typing narrows the device to that full path too; so does a pick that already knows its path. */
  exactPath?: true;
}

/**
 * WHAT IS PRESSED: at most one facet of each group. Where the host's server takes a person, the place and the files
 * are two parts of the question, each pressed and let go on its own; elsewhere one facet stands at a time.
 */
export type Pressed = readonly Filter[];
export const NONE_PRESSED: Pressed = [];

/** A facet pressed: the same one again lets it go; `apart` keeps the other groups' facets, else it is the only one. */
export function pressOf(pressed: Pressed, next: Filter, apart: boolean): Pressed {
  const same = pressedBy(pressed, filterPick(next));
  const others = pressed.filter(
    (f) => f.group !== next.group && (apart || next.group === "tag" || f.group === "tag"),
  );
  return same ? others : [...others, next];
}

/** The store's own filters for what is pressed, side by side — the narrowed question goes to the store. */
export function storeFiltersOf(pressed: Pressed): ServerSearchFilters | undefined {
  const out: ServerSearchFilters = {};
  for (const filter of pressed) {
    if (filter.group === "folder" && filter.raw) out.folder = filter.raw;
    else if (filter.group === "from" && filter.raw) out.sender = filter.raw;
    else if (filter.group === "refine") out.hasAttachments = true;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

export function matchesFolder(message: EngineMessage, filter: Filter): boolean {
  return filter.exactPath
    ? message.folder === filter.raw
    : folderKeyOf(message.folder) === (filter.raw === undefined ? filter.label : folderKeyOf(filter.raw));
}

/** One pressed facet holds for a letter. */
export function matchesFacet(m: EngineMessage, filter: Filter): boolean {
  if (filter.group === "folder") return matchesFolder(m, filter);
  if (filter.group === "tag") return filter.raw !== undefined && m.labels?.includes(filter.raw) === true;
  if (filter.group === "from") {
    return filter.raw !== undefined
      ? m.from.address.toLowerCase() === filter.raw.toLowerCase()
      : (m.from.name ?? displayAddress(m.from.address)) === filter.label;
  }
  return m.hasAttachments;
}

/** What is pressed narrows the device's first paint; the store answers it by itself. */
export function applyFilter(list: readonly SearchHit[], pressed: Pressed): readonly SearchHit[] {
  if (pressed.length === 0) return list;
  return list.filter(({ message: m }) => pressed.every((f) => matchesFacet(m, f)));
}

/** The pick a facet item carries, as the filter it becomes. */
export function filterOf(pick: SearchFacetPick, t: Translator): Filter {
  if (pick.group === "refine") return { group: "refine", label: t("facetAttachment") };
  return {
    group: pick.group,
    label: pick.key,
    ...(pick.raw !== null ? { raw: pick.raw } : {}),
    ...(pick.group === "folder" && (pick.exactPath || pick.raw !== null) ? { exactPath: true } : {}),
  };
}

/** Is this item a pressed one. */
function pressedBy(pressed: Pressed, pick: SearchFacetPick): boolean {
  return pressed.some((f) => {
    if (f.group !== pick.group) return false;
    if (pick.group === "refine") return true;
    // A restored filter can spell the label differently from the menu; the raw address decides, as matchesFacet does.
    if (pick.group === "from" && f.raw !== undefined && pick.raw !== null)
      return f.raw.toLowerCase() === pick.raw.toLowerCase();
    if (pick.group === "folder" && (f.raw === undefined || pick.raw === null))
      return f.raw === undefined && pick.raw === null && f.label === pick.key;
    if ((pick.group === "folder" || pick.group === "tag") && f.raw !== undefined && pick.raw !== null)
      return f.raw === pick.raw;
    return f.label === pick.key;
  });
}

type StoreFacets = { q: string; facets: ServerSearchFacets; exact: boolean } | null;

/**
 * THE STORE'S FACETS FOR THE TEXT THAT PRODUCED THEM, kept from the unnarrowed question so pressing one does not zero
 * the others. Kept under the text of the question that PRODUCED them (`question` is this render's): the render after
 * a new text still holds the old answer.
 */
export function useStoreFacets(
  ready: StoreSearchMeta | null,
  pressed: Pressed,
  question: number,
  askedText: { readonly current: { question: number; text: string } | null },
): StoreFacets {
  const [kept, setKept] = useState<StoreFacets>(null);
  const unpressed = pressed.length === 0;
  const facets = ready?.facets;
  const exact = !!(ready?.totalExact && ready.facetsExact);
  useEffect(() => {
    const own = askedText.current;
    // An answer without facets empties the cache, so an earlier question's counts never stand. Counted only
    // where the facets themselves are exact: an older store's count letters, never the rows listed.
    if (unpressed && own?.question === question) setKept(facets ? { q: own.text, facets, exact } : null);
  }, [facets, exact, unpressed, question, askedText]);
  // While nothing is pressed, a read without facets answers null: the device counts its own rows.
  return unpressed && !facets ? null : kept;
}

/**
 * The facet groups, in their order: from, folder, files. Over the store's facets their numbers only while the total
 * is exact: past the store's cap they count the first page's candidates, so the chips stand without them.
 */
export function facetGroupsOf(
  facets: ServerSearchFacets | null,
  exact: boolean,
  rows: () => readonly EngineMessage[],
  pressed: Pressed,
  t: Translator,
): SearchFacetGroup[] {
  const groups: SearchFacetGroup[] = [];
  const item = (pick: SearchFacetPick, label: string, count: number | null): SearchFacetItem => ({
    pick,
    label,
    count,
    pressed: pressedBy(pressed, pick),
  });
  if (facets) {
    const counted = (n: number): number | null => (exact ? n : null);
    if (facets.sender.length) {
      groups.push({
        group: "from",
        items: facets.sender.slice(0, 5).map((x) => {
          const label = displayAddress(x.address);
          return item({ group: "from", key: label, raw: x.address }, label, counted(x.count));
        }),
      });
    }
    const folders = folderPicks(Object.keys(facets.folder));
    if (folders.length) {
      groups.push({
        group: "folder",
        items: folders.map((pick) => item(pick, pick.key, counted(facets.folder[pick.raw]))),
      });
    }
    if (facets.hasAttachments.true > 0) {
      groups.push({
        group: "refine",
        items: [item({ group: "refine" }, t("facetAttachment"), counted(facets.hasAttachments.true))],
      });
    }
    return groups;
  }
  // Each chip counts the conversations a press would list: one row per conversation, a member deciding.
  const senders = new Map<string, { raw: string; name: string | null; keys: Set<string> }>();
  const folders = new Map<string, Set<string>>();
  const attached = new Set<string>();
  const add = (into: Map<string, Set<string>>, at: string, key: string): void => {
    const held = into.get(at);
    if (held) held.add(key);
    else into.set(at, new Set([key]));
  };
  for (const m of rows()) {
    const key = searchConversationKeyOf(m);
    const at = m.from.address.toLowerCase();
    const held = senders.get(at);
    if (held) held.keys.add(key);
    else senders.set(at, { raw: m.from.address, name: m.from.name, keys: new Set([key]) });
    add(folders, folderKeyOf(m.folder), key);
    if (m.hasAttachments) attached.add(key);
  }
  const attachments = attached.size;
  if (senders.size) {
    // One display name over different addresses would press into a single choice matching both; the shared labels
    // are counted here, and each such pick wears the address itself, so its filter sends one sender only.
    const named = [...senders.values()].map(({ raw, name, keys }) => {
      // A name of only invisible break controls reads as nothing on screen; the address wears the row then.
      const key = displayNameKey(name ?? "");
      const label = key ? (name ?? "") : displayAddress(raw);
      return { raw, label, key: key || displayNameKey(displayAddress(raw)), keys };
    });
    // Precomposed and decomposed spellings of one accented name look alike; one NFC key counts and reserves both.
    const shared = new Map<string, number>();
    for (const { key } of named) {
      shared.set(key, (shared.get(key) ?? 0) + 1);
    }
    // A name that equals another sender's displayed address would label that sender's own row twice;
    // the addresses on offer are reserved once here, and such a row wears its own address instead.
    const reserved = new Set(named.map((one) => displayNameKey(displayAddress(one.raw))));
    groups.push({
      group: "from",
      items: named
        .map(({ key, ...one }) => ({
          ...one,
          label: (shared.get(key) ?? 0) > 1 || reserved.has(key) ? displayAddress(one.raw) : one.label,
        }))
        .sort((a, b) => b.keys.size - a.keys.size)
        .slice(0, 5)
        .map(({ raw, label, keys }) => item({ group: "from", key: label, raw }, label, keys.size)),
    });
  }
  if (folders.size) {
    groups.push({
      group: "folder",
      items: [...folders.entries()].map(([view, keys]) =>
        item({ group: "folder", key: view, raw: null }, view, keys.size),
      ),
    });
  }
  if (attachments > 0) {
    groups.push({ group: "refine", items: [item({ group: "refine" }, t("facetAttachment"), attachments)] });
  }
  return groups;
}

/**
 * A pressed part of the question stands among the facets while it is pressed, even where this answer counted none of
 * it (the words changed under it): it is let go by its own press, never hidden.
 */
export function withPressed(groups: SearchFacetGroup[], pressed: Pressed): SearchFacetGroup[] {
  let out = groups;
  for (const f of pressed) {
    const group = out.find((g) => g.group === f.group);
    if (group?.items.some((it) => it.pressed)) continue;
    let items = group?.items ?? [];
    // One name can name a leaf chip or a path chip; on a collision each side with a path wears its whole path.
    const name = f.group === "folder" ? displayNameKey(f.label) : null;
    const twin =
      name === null
        ? undefined
        : items.find((other) => other.pick.group === "folder" && displayNameKey(other.pick.key) === name);
    const whole = twin && f.raw !== undefined ? f.raw : f.label;
    const it: SearchFacetItem = { pick: filterPick(f, whole), label: whole, count: null, pressed: true };
    if (twin && twin.pick.group === "folder") {
      const { raw, ...rest } = twin.pick;
      if (raw !== null) {
        items = items.map((other) =>
          other === twin ? { ...other, pick: { ...rest, raw, key: raw }, label: raw } : other,
        );
      }
    }
    out = group
      ? out.map((g) => (g === group ? { ...g, items: [it, ...items] } : g))
      : [...out, { group: f.group, items: [it] }];
  }
  return out;
}

/** The pick a pressed facet came from, renamed by `key` where the chip wears the whole path. */
function filterPick(f: Filter, key = f.label): SearchFacetPick {
  if (f.group === "refine") return { group: "refine" };
  if (f.group === "folder" && f.exactPath)
    return { group: "folder", key, raw: f.raw ?? null, exactPath: true };
  return { group: f.group, key, raw: f.raw ?? null };
}

export interface FacetsInput {
  readonly scope: SearchListInput["scope"];
  readonly store: StorePass;
  readonly engine: OhmailEngine;
  readonly trimmed: string;
  readonly resting: boolean;
  readonly storeFilters: ServerSearchFilters | undefined;
  readonly pressed: Pressed;
  /** The place and the files are two parts of the question (the host's server takes a person). */
  readonly apart: boolean;
  /** The device's pass answered this text. */
  readonly answered: boolean;
  readonly similarOn: boolean;
  readonly paint: DevicePaint;
  /** The store's walked slots. */
  readonly walked: number;
  readonly tags: SearchListInput["tags"];
  readonly selectedTag?: string;
  readonly t: Translator;
}

/**
 * THE FACETS THE LIST OFFERS: the store's for this text once its summary landed, else counted over the rows a facet
 * fallback may count (the device's paint, or the store's held pages as of this render's revision).
 */
export function useFacets({
  scope,
  store,
  engine,
  trimmed,
  resting,
  storeFilters,
  pressed,
  apart,
  answered,
  similarOn,
  paint,
  walked,
  tags,
  selectedTag,
  t,
}: FacetsInput): SearchFacetGroup[] {
  const storeFacets = useStoreFacets(store.ready, pressed, store.question, store.askedText);
  const facets = storeFacets && storeFacets.q === trimmed ? storeFacets.facets : null;
  const rows = (): EngineMessage[] => {
    if (store.ready === null)
      return (similarOn ? [...paint.merged, ...paint.mergedSimilar] : paint.merged).map((h) => h.message);
    const out: EngineMessage[] = [];
    for (let i = 0; i < walked; i++) {
      const r = store.walker.rowAt(i);
      if (r !== null && r !== "gone") out.push(r);
    }
    return out;
  };
  const groups =
    answered && (!apart || trimmed !== "")
      ? facetGroupsOf(facets, storeFacets?.exact === true, rows, pressed, t)
      : [];
  if (!resting && tags?.length) {
    groups.push({
      group: "tag",
      items: tags.map(({ id, name }) => ({
        pick: { group: "tag", key: name, raw: id },
        label: name,
        count: null,
        pressed: id === selectedTag,
      })),
    });
  }
  const places = useSearchPlaceInventory(engine, scope, apart);
  if (!apart) return withPressed(groups, pressed);
  const asked = store.askedText.current;
  const folderMatches =
    store.ready?.facetsExact &&
    asked?.question === store.question &&
    asked.text === trimmed &&
    asked.filters === storeFilters
      ? store.ready.facets?.folder
      : undefined;
  const matchCounts = folderMatches && new Map(Object.entries(folderMatches));
  const inventory: SearchFacetGroup = {
    group: "folder",
    items: places.map((place) => {
      const pick = trimmed === "" ? { ...place.pick, exactPath: true as const } : place.pick;
      return {
        ...place,
        pick,
        count: resting ? place.count : matchCounts ? (matchCounts.get(place.pick.raw) ?? 0) : null,
        pressed: pressedBy(pressed, pick),
      };
    }),
  };
  const offered = groups.filter((group) => group.group !== "folder");
  offered.push(inventory);
  if (!offered.some((group) => group.group === "refine")) {
    offered.push({
      group: "refine",
      items: [
        {
          pick: { group: "refine" },
          label: t("facetAttachment"),
          count: null,
          pressed: pressedBy(pressed, { group: "refine" }),
        },
      ],
    });
  }
  return withPressed(offered, pressed);
}
