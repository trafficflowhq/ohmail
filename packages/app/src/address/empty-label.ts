/** The sentence an empty address column shows: one decision, both surfaces, no duplicate logic. */
import { displayAddress } from "@ohmail/app-logic/text/idn";
import type { AddressModel } from "@ohmail/app-logic/address";
import type { Text } from "../text/index.js";

/**
 * `detailed` picks the archive's longer sentence with the decoded address (the list's column) over
 * the plain one (the reading column's blank). A senders-only archive searched only the recent mail
 * and only by sender, so the "to" column says that, and the "All" column says the search's own
 * "nothing matched" instead of claiming nothing exists — the scope is what the bySenderWhy line
 * already states.
 */
export function addressEmpty(model: AddressModel, t: Text, search: Text, detailed: boolean): string {
  if (model.side === "to" && model.archive?.coverage === "senders-only") return search("saidBoundedEmpty");
  if (model.query.trim() || (model.side === "all" && model.archive?.coverage === "senders-only"))
    return search("nothingMatched");
  if (detailed && model.archive)
    return t(`archive.empty.${model.side}`, { address: displayAddress(model.address) });
  return t(`empty.${model.side}`);
}
