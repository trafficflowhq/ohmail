import { useState } from "react";
import { Button } from "@ohmail/ui/base";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import { displayAddressee } from "@ohmail/app-logic/text/idn";
import { useText } from "../text/index.js";

export function InvitationGuests({ invitees }: Pick<CalendarEventRecord, "invitees">) {
  const text = useText("readerInvitation");
  const [all, showAll] = useState(false);
  const remaining = invitees.length - 3;
  return (
    <>
      {(all ? invitees : invitees.slice(0, 3))
        .map((person) => displayAddressee(person.name, person.address))
        .join(", ")}
      {remaining > 0 && (
        <>
          {" "}
          <Button kind="quiet" size="s" expanded={all} onPress={() => showAll(!all)}>
            {all ? text("fewerGuests") : text("moreGuests", { count: remaining })}
          </Button>
        </>
      )}
    </>
  );
}
