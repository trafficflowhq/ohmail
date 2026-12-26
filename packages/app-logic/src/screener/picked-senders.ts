/** THE SENDERS A SCREENER ROW IS PICKED BY, for the one selection every list has. */
import type { ScreenerSenderDTO } from "@ohmail/wire";
import { rowDecisions, senderKey } from "@ohmail/client-engine";
import type { RowMembers, SelectableRow } from "../lists/selection.js";

/** A sender as the list picks them: by the letter that names them, which a newer letter of theirs replaces. */
interface PickedSender {
  readonly id: string;
  readonly from: { readonly address: string };
}

/** Where each sender stands in these rows; null for one with several rows, where no one of them is the other's heir. */
const placesOf = new WeakMap<readonly SelectableRow<PickedSender>[], Map<string, string | null>>();
function placeOf(rows: readonly SelectableRow<PickedSender>[], address: string): string | undefined {
  let places = placesOf.get(rows);
  if (!places) {
    places = new Map();
    for (const { members } of rows)
      for (const { id, from } of members) {
        const key = senderKey(from.address);
        places.set(key, places.has(key) ? null : id);
      }
    placesOf.set(rows, places);
  }
  return places.get(senderKey(address)) ?? undefined;
}

/** A folded conversation is each of its senders: one who joins it later was never picked. */
export const PICKED_SENDERS: RowMembers<ScreenerSenderDTO, PickedSender> = {
  of: (row) =>
    row.conversation
      ? rowDecisions(row).map(({ sender, representative }) => ({ id: representative, from: sender.from }))
      : [row],
  successor: (gone, rows) => placeOf(rows, gone.from.address),
};
