import { deleteAudienceOf, type CalendarEventRecord } from "@ohmail/app-logic/calendar";
import type {
  CalendarAct,
  CalendarChangeScope,
  CalendarEventFields,
  CalendarRemoveScope,
} from "@ohmail/wire";
import type { EditableEvent } from "./editable-event.js";

function guestsOf(record: CalendarEventRecord) {
  const normalized = (address: string) => address.trim().toLowerCase();
  const organizer = normalized(record.organizer?.address ?? "");
  const guests = new Map<string, string>();
  for (const invitee of record.invitees) {
    const address = normalized(invitee.address);
    if (address && address !== organizer) guests.set(address, invitee.name?.trim() || invitee.address);
  }
  return {
    names: [...guests.values()],
    addresses: [...guests.keys()].sort(),
    organizer: organizer || null,
  };
}

export interface GuestUpdate {
  readonly names: readonly string[];
  readonly audience: { readonly organizer: string | null; readonly guests: readonly string[] };
  readonly proposal: string;
  readonly invited: readonly string[];
}

export function guestUpdate(
  record: CalendarEventRecord,
  change: Partial<CalendarEventFields>,
  scope?: CalendarChangeScope | CalendarRemoveScope,
): GuestUpdate {
  const scoped = scope && record.deleteMembers && deleteAudienceOf(record.deleteMembers, scope);
  if (scoped && !change.invitees) {
    return { ...scoped, invited: [], proposal: JSON.stringify(change) };
  }
  const guests = guestsOf(record);
  const invited =
    change.invitees?.filter((person) => {
      const address = person.address.trim().toLowerCase();
      return address !== guests.organizer && !guests.addresses.includes(address);
    }) ?? [];
  const names = invited.map((person) => person.name?.trim() || person.address);
  return {
    names: [...guests.names, ...names],
    invited: names,
    audience: { organizer: guests.organizer, guests: guests.addresses },
    proposal: JSON.stringify(change),
  };
}

/**
 * Who a removal names. A shared copy whose organizer no line names by a mail address is removed as it stands:
 * its server tells whom it names, and there is no audience to confirm.
 */
export function removalGuestUpdate(
  current: Pick<EditableEvent, "sharedCopy">,
  record: CalendarEventRecord,
): GuestUpdate {
  const update = guestUpdate(record, {});
  return current.sharedCopy && update.audience.organizer === null && update.audience.guests.length > 0
    ? { ...update, names: [], audience: { organizer: null, guests: [] } }
    : update;
}

export function editGuestUpdate(
  { record, exception, connection, sharedCopy }: EditableEvent,
  change: Partial<CalendarEventFields>,
  scope?: CalendarChangeScope | CalendarRemoveScope,
): GuestUpdate {
  if (sharedCopy) {
    if (
      (connection?.provider === "google" || connection?.provider === "microsoft") &&
      !record.repeat &&
      record.organizer &&
      guestsOf(record).addresses.length > 0
    ) {
      return guestUpdate(record, change, scope);
    }
    // CalDAV handles notifications for the shared copy. A series names its reviewed audience.
    const scoped = scope && record.deleteMembers && deleteAudienceOf(record.deleteMembers, scope);
    return {
      names: [],
      audience: scoped ? scoped.audience : { organizer: null, guests: [] },
      invited: [],
      proposal: JSON.stringify(change),
    };
  }
  if (
    exception &&
    scope?.kind === "occurrence" &&
    !(connection?.provider === "caldav" && record.deleteMembers)
  )
    return guestUpdate(exception, change);
  return guestUpdate(record, change, scope);
}

export function eventUpdate(
  record: CalendarEventRecord,
  base: string,
  change: Partial<CalendarEventFields>,
  scope: CalendarChangeScope,
  update: Pick<GuestUpdate, "audience"> = guestUpdate(record, change, scope),
): CalendarAct {
  return {
    kind: "calendar_event_update",
    scope,
    eventId: record.id,
    base,
    change,
    audience: update.audience,
  };
}
