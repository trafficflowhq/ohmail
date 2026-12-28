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
  // No archive answers here, so only the device's mirror was searched: say that scope, not "nothing".
  if (model.archive?.archive?.state === "unavailable") return search("noLocalMatch");
  if (model.side === "to" && model.archive?.coverage === "senders-only") return search("saidBoundedEmpty");
  // A ready pass still importing means older mail is not searched yet, even when coverage is complete.
  const pass = model.archive?.archive;
  const importing = pass?.state === "ready" && pass.importing;
  if (model.query.trim() || importing || (model.side === "all" && model.archive?.coverage === "senders-only"))
    return search("nothingMatched");
  if (detailed && model.archive)
    return t(`archive.empty.${model.side}`, { address: displayAddress(model.address) });
  return t(`empty.${model.side}`);
}
