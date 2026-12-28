/**
 * AN ADDRESS, LIVE: what an address's seat calls once (`packages/app/src/address/Seat.tsx`). Every letter this device
 * holds from and to one address (the engine's address index, the same answer Search's address rows read), the
 * address the route names, and each letter's place in the person's words.
 *
 * The archive pass is scoped to the address and selected direction.
 */
import { useMemo, useState } from "react";
import type { EngineMessage } from "@ohmail/wire";
import { atStamp, useDerivedVersion, useEngine } from "../engine/context.js";
import type { PlaceLiveArgs } from "../lists/place-live.js";
import { usePlaceListFeed, usePlaceListKeys, type PlaceListLiveOwn } from "../place-list/live.js";
import { arrivalAt } from "../place-list/place-list.js";
import { useStableCallback } from "../press/stable-callback.js";
import { useDayClock } from "../session/day-clock.js";
import { stampOver } from "../text/format.js";
import { useAddressView } from "./archive.js";
import { useAddressList, type AddressModel, type AddressSide } from "./model.js";

/** What only an address's seat can read. */
export interface AddressLiveOwn extends PlaceListLiveOwn {
  readonly back: AddressModel["back"];
  /** The zone the reader's clock runs in. */
  readonly zone: string;
  /** A folder as the person reads it: its place's word where it is a place's, else its last part. */
  readonly placeLabel: (folder: string) => string;
}

export function useAddressLive(args: PlaceLiveArgs, own: AddressLiveOwn): AddressModel {
  const engine = useEngine();
  const derived = useDerivedVersion();
  const now = useDayClock(null, own.zone);
  /* The route names the address; a link that names none is an answered question with nothing in it. */
  const address = args.route.sub ?? "";
  const [choice, setChoice] = useState<{ address: string; side: AddressSide }>({ address, side: "all" });
  const side = choice.address === address ? choice.side : "all";
  if (choice.address !== address) setChoice({ address, side });
  /* Only device letters enter the list; From and To keep the whole device set for names and counts. */
  const { deviceMessages: messages, ...archive } = useAddressView({
    engine,
    version: derived,
    address,
    direction: side === "all" ? "any" : side,
  });
  /* One resolver keyed by id, shared by the visible hits and the ready pass: the store is read once
     per letter, so a letter gone from the store leaves both the rows and the counts. */
  const projection = useMemo(() => {
    const read = new Map<string, EngineMessage | null>();
    const rowOf = (id: string, message: EngineMessage): EngineMessage | null => {
      if (!read.has(id)) read.set(id, engine.storePageRow(message));
      return read.get(id) ?? null;
    };
    const rows = archive.items
      .map(({ hit }) => rowOf(hit.message.id, hit.message))
      .filter((row) => row !== null);
    /* An archive-only letter arrives after the device rows were made, so the whole list is put into date
       order once any of them is such a letter; equal times keep the order they came in, as do the source hits and the ready pass. */
    if (archive.items.some((item) => item.archiveOnly)) rows.sort((a, b) => arrivalAt(b) - arrivalAt(a));
    const pass = archive.archive;
    const kept = pass?.state === "ready" ? pass.items.filter((m) => rowOf(m.id, m) !== null) : null;
    return {
      rows: atStamp(derived, rows),
      view: {
        items: archive.items,
        counts: archive.counts,
        coverage: archive.coverage,
        indexing: archive.indexing,
        rows,
        archive:
          pass?.state === "ready" && kept
            ? {
                ...pass,
                items: kept,
                /* The total loses only the letters removed, floored at what is left, so a full page stays full. */
                total: Math.max(pass.total - (pass.items.length - kept.length), kept.length),
              }
            : pass,
      },
    };
  }, [archive.archive, archive.counts, archive.coverage, archive.indexing, archive.items, engine, derived]);
  const feed = usePlaceListFeed(args, own, projection.rows);
  const { placeLabel } = own;
  const model = useAddressList({
    ...feed.list,
    walk: { ...feed.list.walk, replacePreview: (id) => args.commands.open(id, "replace") },
    arrival: "first",
    address,
    messages,
    side,
    archive: projection.view,
    choose: (next) => setChoice({ address, side: next }),
    settled: feed.settled,
    owed: feed.owed,
    placeOf: useStableCallback((message: EngineMessage) => placeLabel(message.folder)),
    stamp: useMemo(() => stampOver(now), [now]),
    back: own.back,
  });
  usePlaceListKeys(model.list, own);
  return model;
}
