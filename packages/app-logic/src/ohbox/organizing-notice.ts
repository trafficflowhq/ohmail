import { organizerSituation, type OrganizerSituationFacts } from "@trafficflow/core/reader-refusal";
import { agreedHere } from "../mailboxes/first-run/decision-asked.js";
import type { NotOrganizingYet } from "../mail-state/mail-state.js";

/** A pending attach still has a reader's lease, but there is no setup action to offer. */
export function organizingNoticeOf(
  facts: readonly (OrganizerSituationFacts & { id: string; address: string })[] | null,
): NotOrganizingYet | null {
  if (facts === null) return null;
  const active = facts.filter((mailbox) => mailbox.status !== "disabled");
  const mailboxes = active.flatMap((mailbox) => {
    const situation = organizerSituation(mailbox);
    if (situation.kind !== "nothing_organizes") return [];
    // A successful Agree can precede the first roster read that carries consent.
    if (situation.why === "never_agreed" && agreedHere(mailbox.id)) return [];
    return [{ id: mailbox.id, address: mailbox.address, why: situation.why }];
  });
  return mailboxes.length ? { mailboxes, every: mailboxes.length === active.length } : null;
}
