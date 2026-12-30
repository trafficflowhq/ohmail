/**
 * WHAT THE FOUR LIST PLACES BESIDE THE READER FEED ALIKE (History, a tag, a folder, an address): the letter open in
 * the place, its mark through the one seam and a letter's verbs (the list places' one verbs record, `verbs.ts`,
 * called here once a place), the hit another place opened into it as entered, the walk's seat, the mail state's
 * two facts and the mirror's tags. Each place's own `live.ts` calls this once and adds what is its own; nothing here is a place's.
 */
import type { EngineMessage, TagDTO } from "@ohmail/wire";
import { queryAllVisible } from "../lists/visible-dom.js";
import { beginOpen } from "../session/ui-vitals.js";
import type { PlaceLiveArgs } from "../lists/place-live.js";
import type { PlaceList, PlaceListInput } from "./place-list.js";
import { usePlaceVerbs, type PlaceVerbsOwn } from "./verbs.js";
import { CURSOR_HINT_MS, useListWalkKeys, type ListWalkSeat, type ListZones } from "./walk.js";

/** What only a list place's seat can read, alike for the four: what the verbs record takes, and the walk's words. */
export interface PlaceListLiveOwn extends PlaceVerbsOwn, ListZones {
  readonly rowsSelector?: string;
  /** A restored entry can have an intentionally empty reading column. */
  readonly readerClosed?: boolean;
  /** The walk's keys as the key sheet names them, and the sentences a placed cursor is said with: the list's first
   * row's, and another row's. */
  readonly keys: ListWalkSeat["labels"] & {
    readonly placed: (label: string) => string;
    readonly placedHere: (label: string) => string;
  };
}

/** Of the rows a list drew, the letter whose row holds the keyboard, itself or one of its small buttons, or none:
 * the focus is read through the rows' own document. */
function heldRow(rows: readonly HTMLElement[]): string | null {
  const held = rows.length > 0 ? rows[0]!.ownerDocument.activeElement : null;
  if (!(held instanceof HTMLElement)) return null;
  const row =
    held.closest<HTMLElement>(".oh-row[data-id]") ??
    held.closest<HTMLElement>(".oh-row-slot")?.querySelector<HTMLElement>(".oh-row[data-id]") ??
    null;
  return row?.dataset.id ?? null;
}

/**
 * What a list's model takes of the frame and of the verbs, WHOLE: the letter open and the way to open one, the mark,
 * a letter's verbs, the entered hit and the walk's seat. A place spreads it into its model's input (`...feed.list`),
 * so a member the list's model gains reaches every place through that one line. What is left is the place's own: its
 * rows, and its word on arrival.
 */
export type PlaceListSeat = Omit<PlaceListInput, "rows" | "arrival">;

export interface PlaceListFeed {
  readonly list: PlaceListSeat;
  readonly settled: boolean;
  readonly owed: boolean;
  /** The mirror's tags, as the stamp of the mirror read them. */
  readonly tags: readonly TagDTO[];
}

/**
 * The feed of a list place beside the reader. `surface`: the rows the place shows past the mirror (History's store
 * pages), by which a verb resolves a row the mirror does not hold.
 */
export function usePlaceListFeed(
  args: PlaceLiveArgs,
  own: PlaceListLiveOwn,
  surface: readonly EngineMessage[],
): PlaceListFeed {
  const { verbs, markSeen, tags, settled, owed } = usePlaceVerbs(args, own, surface);
  const { route, report } = args;
  const { placed, placedHere, ...labels } = own.keys;
  const { rowsSelector } = own;
  const list: PlaceListSeat = {
    openId: route.open,
    open: args.commands.open,
    markSeen,
    act: verbs.onMessageAction,
    verbs,
    entered: args.entered,
    walk: {
      columns: args.plan.columns,
      readerClosed: own.readerClosed === true,
      replacePreview: (id) => args.commands.open(id, "replace"),
      /* A tag, a folder and an address are each a list of their own under the place's one seat. */
      list: `${route.place}/${route.sub ?? ""}`,
      labels,
      markOpen: beginOpen,
      rowRendered:
        rowsSelector === undefined
          ? undefined
          : (id) => queryAllVisible<HTMLElement>(rowsSelector).some((row) => row.dataset.id === id),
      keyboardRow:
        rowsSelector === undefined ? undefined : () => heldRow(queryAllVisible<HTMLElement>(rowsSelector)),
      say: (label) => report(placed(label), { duration: CURSOR_HINT_MS }),
      sayHere: (label) => report(placedHere(label), { duration: CURSOR_HINT_MS }),
    },
  };
  return { list, settled, owed, tags };
}

/**
 * THE LIST's KEYS, bound once a place: what the place's live hook calls after its model, with the model's list. `j`,
 * `k`, the arrows and Enter walk it, and a first verb key places its cursor (`walk.ts`).
 */
export function usePlaceListKeys(list: PlaceList, own: PlaceListLiveOwn): void {
  useListWalkKeys(list.walk, own);
}
