import { Fragment, useId, useRef, useState } from "react";
import { Button, useReplacementFocus } from "@ohmail/ui/base";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import { displayAddressee, displayAddress } from "@ohmail/app-logic/text/idn";
import { displayNameKey } from "@ohmail/app-logic/text";
import { useText } from "../text/index.js";

export function InvitationGuests({ invitees }: Pick<CalendarEventRecord, "invitees">) {
  const text = useText("readerInvitation");
  const [all, showAll] = useState(false);
  const id = useId();
  // A shrink can take the guest button away; the shared hook gives the place back to the names.
  const host = useRef<HTMLSpanElement | null>(null);
  const focus = useReplacementFocus(host, (element) => element);
  const remaining = invitees.length - 3;
  // Guests sharing a name are told apart by their address: group by display name first, so a name
  // in the first three learns the group has twins even before its twin is shown.
  const addressesByName = new Map<string, Set<string>>();
  for (const person of invitees) {
    const label = displayAddressee(person.name, person.address);
    const key = displayNameKey(label);
    const group = addressesByName.get(key) ?? new Set<string>();
    addressesByName.set(key, group);
    const readable = displayAddress(person.address);
    if (person.address !== "" && displayNameKey(label) !== displayNameKey(readable)) group.add(readable);
  }
  const names = (people: typeof invitees, start: number) =>
    people.map((person, i) => {
      const label = displayAddressee(person.name, person.address);
      const group = addressesByName.get(displayNameKey(label));
      const shownAddress = person.address !== "" ? displayAddress(person.address) : "";
      return (
        <Fragment key={start + i}>
          {label}
          {group && group.size > 1 && shownAddress !== "" ? (
            <span className="oh-vh">{" (" + shownAddress + ")"}</span>
          ) : null}
          {i < people.length - 1 ? ", " : null}
        </Fragment>
      );
    });
  return (
    <span ref={host} tabIndex={-1} {...focus}>
      {names(invitees.slice(0, 3), 0)}
      {remaining > 0 && (
        <>
          {all ? ", " : null}
          <span id={id} aria-live="polite" aria-atomic="true">
            {all ? names(invitees.slice(3), 3) : null}
          </span>{" "}
          <Button kind="quiet" size="s" expanded={all} controls={id} onPress={() => showAll(!all)}>
            {all ? text("fewerGuests") : text("moreGuests", { count: remaining })}
          </Button>
        </>
      )}
    </span>
  );
}
