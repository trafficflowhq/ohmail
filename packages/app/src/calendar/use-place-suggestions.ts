import type { PlaceSuggestAnswer } from "@ohmail/wire";
import { createElement, useId, useMemo, useRef, useState } from "react";
import { fold, type CalendarEventRecord, type CalendarRecord } from "@ohmail/app-logic/calendar";
import { Icon, suggestionStore, useSuggestions, type SuggestionRow } from "@ohmail/ui/base";
import { useFrame } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useLocale, useText, useTimeZone } from "../text/index.js";

import { placeRegion, placeSecondLine } from "./place-region.js";

const MAPS = "https://www.openstreetmap.org/search";
export const PLACE_CREDIT = "https://www.openstreetmap.org/copyright";

interface PlaceRow extends SuggestionRow {
  readonly value: string;
  readonly credit?: "osm";
  readonly source: object;
}

// One place is one key, wherever it came from: a saved "Grand  Hall" and a found "Grand Hall" are the same place.
const placeKey = (value: string) => fold(value.trim()).replace(/\s+/gu, " ");
// The signs a room is written with part its words; an "&" does not, so a name such as "B&B" stays one word.
const words = (text: string) => fold(text).match(/[\p{L}\p{N}&'’+]+/gu) ?? [];
const link = /(?:[a-z][a-z0-9+.-]*:\/\/|mailto:|tel:|\bwww\.|\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/:?#]|$))/i;
// The call labels of both languages are words for a call, not a place: whole keys only, never a prefix.
const noPlace = new Set(["call", "phone", "video call", "online", "anruf", "telefon", "videoanruf"]);
const physicalPlace = (place: string) => !!place && !link.test(place) && !noPlace.has(placeKey(place));

function ownPlaces(
  events: readonly { record: CalendarEventRecord }[],
  readable: ReadonlySet<string>,
  typed: string,
  exclude?: string,
) {
  const places = new Map<string, { value: string; count: number; last: string }>();
  // One pass over each distinct spelling: the heavy folding runs once per venue, not once per record.
  const seen = new Map<string, string | null>();
  const query = words(typed);
  for (const { record } of events) {
    if (
      record.id === exclude ||
      record.status === "cancelled" ||
      record.heldBack ||
      !readable.has(record.calendarId) ||
      !record.place ||
      (record.callLink ? record.place.trim() === record.callLink.trim() : false)
    )
      continue;
    const value = record.place.trim();
    if (!seen.has(value)) {
      // The venue is broken into words only when something is typed; an empty query keeps every venue.
      let matches = physicalPlace(value);
      if (matches && query.length > 0) {
        const venueWords = words(value);
        matches = query.every((part) => venueWords.some((word) => word.startsWith(part)));
      }
      seen.set(value, matches ? placeKey(value) : null);
    }
    const key = seen.get(value);
    if (key === null || key === undefined) continue;
    const prior = places.get(key);
    const last = record.startsAt;
    places.set(
      key,
      prior && prior.last >= last
        ? { ...prior, count: prior.count + 1 }
        : { value, last, count: (prior?.count ?? 0) + 1 },
    );
  }
  return [...places.entries()].sort(([, a], [, b]) => b.count - a.count || b.last.localeCompare(a.last));
}

function remoteRows(
  answer: PlaceSuggestAnswer,
  own: readonly PlaceRow[],
  source: { region: ReturnType<typeof placeRegion>; locale: string },
): PlaceRow[] {
  const seen = new Set(own.map(({ value }) => placeKey(value)));
  return answer.places.flatMap(({ first, second: locality, kind, country }) => {
    const second = placeSecondLine(locality, country, source.region.home, source.locale);
    const value = [first, second].filter(Boolean).join(", ");
    const key = placeKey(value);
    if (seen.has(key) || !physicalPlace(first)) return [];
    seen.add(key);
    return [
      {
        id: `result:${fold(value)}`,
        primary: first,
        secondary: second,
        value,
        credit: answer.credit ?? undefined,
        mark: createElement(Icon, {
          name: kind === "address" ? "house" : kind === "town" ? "town" : "place",
          size: 20,
        }),
        source,
      },
    ];
  });
}

export function usePlaceSuggestions(
  place: string | null,
  onText: (place: string) => void,
  {
    phone,
    exclude,
    zone,
    onTake,
  }: { phone: boolean; exclude?: string; zone?: string | null; onTake?: () => void },
) {
  const { host } = useFrame();
  const { engine } = host;
  const locale = useLocale();
  const t = useText("calendar");
  const deviceZone = useTimeZone();
  const id = useId();
  const anchor = useRef<HTMLInputElement>(null);
  const source = useMemo(
    () => ({
      engine,
      locale,
      region: placeRegion(zone, deviceZone),
      store: suggestionStore<PlaceRow>(),
    }),
    [engine, locale, zone, deviceZone],
  );
  const [unavailable, setUnavailable] = useState<{ source: object; text: string } | null>(null);
  const own = (typed: string) => {
    const port = host.wires.calendar;
    if (port === NONE) return [];
    const readable = new Set(
      engine.store
        .entries<CalendarRecord>("calendar")
        .flatMap(({ entity }) => (entity?.shown && entity.access !== "busy" ? [entity.id] : [])),
    );
    const saved = port.events().filter((e) => !e.neverSent);
    return ownPlaces(saved, readable, typed, exclude)
      .slice(0, phone ? (typed.trim() ? 2 : 5) : 3)
      .map(([key, { value }]) => ({
        id: `held:${key}`,
        primary: value,
        value,
        mark: createElement(Icon, { name: "clock", size: 20 }),
        source,
      }));
  };
  const suggestions = useSuggestions<PlaceRow>({
    id,
    text: place ?? "",
    onText: (value) => {
      setUnavailable(null);
      onText(value);
    },
    free: true,
    limit: phone ? 5 : 6,
    store: source.store,
    drop: 3600,
    own: (typed) => [{ head: t("location.own"), rows: own(typed) }],
    ask: async (text, signal) => {
      const question = { text, lang: locale, ...source.region };
      const answer = await engine.suggestPlaces?.(question, { signal });
      if (signal.aborted) return [];
      if (answer?.state !== "ok") {
        if (answer?.state === "failed" || answer?.state === "down" || answer?.state === "offline") {
          setUnavailable({ source, text });
        }
        // A limit or outage is not an answer to this prefix. The next visit may succeed.
        throw new Error("No place suggestions");
      }
      setUnavailable(null);
      return [{ rows: remoteRows(answer, own(text), source) }];
    },
    onTake: (row) => {
      if (row.source !== source) return;
      setUnavailable(null);
      onText(row.value);
      onTake?.();
    },
  });
  const groups = suggestions.list.groups.map((group) => ({
    ...group,
    rows: group.rows.filter((row) => row.source === source),
  }));
  return {
    ...suggestions,
    list: {
      ...suggestions.list,
      groups,
      anchor,
      align: "text" as const,
      span: ".oh-ecard, .oh-qa",
      avoid: ".cal-edit-panel",
    },
    anchor,
    unavailable: unavailable !== null && unavailable.source === source && unavailable.text === place?.trim(),
    credit: groups.some((group) => group.rows.some((row) => row.credit === "osm")),
  };
}

export function useMaps(place: string | null) {
  const open = useFrame().host.device.openLink;
  const t = useText("calendar");
  if (open === NONE || !place || !physicalPlace(place.trim())) return undefined;
  const target = new URL(MAPS);
  target.searchParams.set("query", place.trim());
  const href = target.href;
  return {
    label: t("location.maps"),
    title: t("location.mapsTitle"),
    href,
    onPress: () => open(href),
  };
}
