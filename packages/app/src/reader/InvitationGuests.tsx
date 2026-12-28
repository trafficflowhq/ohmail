import { useId, useState } from "react";
import { Button } from "@ohmail/ui/base";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import { displayAddressee } from "@ohmail/app-logic/text/idn";
import { useText } from "../text/index.js";

export function InvitationGuests({ invitees }: Pick<CalendarEventRecord, "invitees">) {
  const text = useText("readerInvitation");
  const [all, showAll] = useState(false);
  const id = useId();
  const remaining = invitees.length - 3;
  const names = (people: typeof invitees) =>
    people.map((person) => displayAddressee(person.name, person.address)).join(", ");
  return (
    <>
      {names(invitees.slice(0, 3))}
      {remaining > 0 && (
        <>
          {all ? ", " : null}
          <span id={id} aria-live="polite" aria-atomic="true">
            {all ? names(invitees.slice(3)) : null}
          </span>{" "}
          <Button kind="quiet" size="s" expanded={all} controls={id} onPress={() => showAll(!all)}>
            {all ? text("fewerGuests") : text("moreGuests", { count: remaining })}
          </Button>
        </>
      )}
    </>
  );
}
