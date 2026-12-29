import {
  folderLeaf,
  VIEW_OF_FOLDER,
  type OhmailEngine,
  type SessionRenewalDoor,
} from "@ohmail/client-engine";
import type { EngineMessage, SearchPlaceCount } from "@ohmail/wire";
import { atStamp } from "../engine/context.js";
import { browserOnlineNow, NetworkContext, subscribeOnlineSnapshot } from "../session/browser-online.js";
import { displayNameKey } from "../text/label-key.js";
import { activeFormatLocale } from "../text/format-words.js";
import { useContext, useEffect, useMemo, useState } from "react";

type InventoryEngine = Pick<OhmailEngine, "read" | "searchPlaces">;
type InventoryScope = string | null | false;

/** The store's facet for a folder path: a view id, or the leaf. */
export const folderKeyOf = (folder: string): string =>
  Object.prototype.hasOwnProperty.call(VIEW_OF_FOLDER, folder)
    ? VIEW_OF_FOLDER[folder as keyof typeof VIEW_OF_FOLDER]
    : folderLeaf(folder);

/** Sorting follows the interface's language, not the device's own locale. */
export function useSearchCollation(): (a: string, b: string) => number {
  const locale = activeFormatLocale();
  return useMemo(() => new Intl.Collator(locale).compare, [locale]);
}

/** The Place picker reads one inventory per engine and account, with the device mirror offline. */
export function useSearchPlaceInventory(
  engine: InventoryEngine | null,
  scope: InventoryScope,
  enabled = true,
  renewal: Pick<SessionRenewalDoor, "onRenewed"> | null = null,
) {
  const [answer, setAnswer] = useState<{
    engine: InventoryEngine;
    scope: InventoryScope;
    places: readonly SearchPlaceCount[];
  }>();
  const serverPlaces = answer?.engine === engine && answer.scope === scope ? answer.places : null;
  const network = useContext(NetworkContext);
  useEffect(() => {
    if (!engine || !enabled || scope === false || serverPlaces !== null) return;
    let current = true;
    let reading = false;
    let queued = false;
    let known = false;
    const read = () => {
      if (!current || known) return;
      if (reading) {
        queued = true;
        return;
      }
      reading = true;
      queued = false;
      void engine.searchPlaces().then((places) => {
        reading = false;
        if (!current) return;
        if (places !== null) {
          known = true;
          setAnswer({ engine, scope, places });
        } else if (queued) read();
      });
    };
    const stop = renewal?.onRenewed(read);
    // When the route comes back, a first answer that stayed null deserves one more ask.
    const onlineNow = network?.read ?? browserOnlineNow;
    let online = onlineNow();
    const dropNetwork = (network?.subscribe ?? subscribeOnlineSnapshot)(() => {
      const up = onlineNow();
      const was = online;
      online = up;
      if (!was && up) read();
    });
    read();
    return () => {
      current = false;
      stop?.();
      dropNetwork();
    };
  }, [engine, scope, enabled, renewal, serverPlaces, network]);
  const messageStamp =
    enabled && engine !== null && serverPlaces === null ? engine.read().stampOf("message") : 0;
  const compare = useSearchCollation();
  return useMemo(() => {
    if (!enabled || !engine) return [];
    const counts =
      serverPlaces === null
        ? mirrorPlaces(engine, compare)
        : new Map(serverPlaces.map(({ folder, count }) => [folder, count]));
    return atStamp(
      messageStamp,
      folderPicks([...counts.keys()]).map((pick) => ({
        pick,
        label: pick.key,
        count: counts.get(pick.raw)!,
      })),
    );
  }, [enabled, engine, messageStamp, serverPlaces, compare]);
}

function mirrorPlaces(
  engine: InventoryEngine,
  compare: (a: string, b: string) => number,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { folder } of engine.read().list<EngineMessage>("message")) {
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  return new Map([...counts].sort(([a, x], [b, y]) => y - x || compare(a, b)));
}

/** Use the display leaf unless two different paths would have the same name, spellings alike included. */
export function folderPicks(paths: readonly string[]): { group: "folder"; key: string; raw: string }[] {
  const derived = paths.map((raw) => {
    const display = folderKeyOf(raw);
    return { raw, display, name: displayNameKey(display) };
  });
  const counts = new Map<string, number>();
  for (const one of derived) counts.set(one.name, (counts.get(one.name) ?? 0) + 1);
  const shadowed = new Set<string>();
  for (const one of derived) {
    if ((counts.get(one.name) ?? 0) > 1) shadowed.add(displayNameKey(one.raw));
  }
  return derived.map(({ raw, display, name }) => ({
    group: "folder",
    key: (counts.get(name) ?? 0) > 1 || shadowed.has(name) ? raw : display,
    raw,
  }));
}
