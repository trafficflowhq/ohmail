import { useId, useState } from "react";
import { Avatar, Icon } from "@ohmail/ui/base";
import { toneStyle } from "@ohmail/ui/calendar";
import { GroupHeading } from "@ohmail/ui/mail";
import type { CalendarAnswer, CalendarInvitee } from "@ohmail/wire";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import { displayAddressee, displayAddress } from "@ohmail/app-logic/text/idn";
import { contactAddressKey as keyOf } from "@ohmail/app-logic/calendar/beside";
import { useText } from "../text/index.js";
import { sentInvitees } from "./edit-draft.js";
import "./event-invitees.css";

const GROUPS = ["accepted", "tentative", "none", "declined", "delegated"] as const;
const ICONS = { accepted: "check", declined: "x" } as const;

type Group = (typeof GROUPS)[number];
const HUES = { accepted: 150, tentative: 78, declined: 25, none: null } as const;

type Person = Pick<CalendarInvitee, "name" | "address">;

function groupOf(answer: CalendarAnswer): Exclude<Group, "delegated"> {
  return answer === "delegated" ? "none" : answer;
}

function GuestAvatar({
  person,
  answer,
  compact,
}: {
  person: Person;
  answer: Exclude<Group, "delegated">;
  compact?: boolean;
}) {
  const icon = answer === "accepted" || answer === "declined" ? ICONS[answer] : undefined;
  return (
    <span className="cal-guest-face" aria-hidden="true">
      <Avatar name={person.name || person.address} address={person.address} size={compact ? "xs" : "s"} />
      <span className="cal-guest-mark" data-answer={answer} style={toneStyle(HUES[answer])}>
        {icon && <Icon name={icon} size={16} className="cal-guest-mark-icon" />}
      </span>
    </span>
  );
}

/** The name and address of one guest row, read with the decoded domain. */
function GuestWords({ person, optional }: { person: Person; optional?: string }) {
  const shown = displayAddressee(person.name, person.address);
  const address = displayAddress(person.address);
  return (
    <span className="cal-guest-person">
      <b>{shown}</b>
      {optional !== undefined && <span className="oh-vh"> {optional}</span>}
      {shown.trim().toLowerCase() !== address.trim().toLowerCase() && (
        <small className="cal-guest-meta">{address}</small>
      )}
    </span>
  );
}

/** The rooms and resources booked for an event, each with its answer, under a heading of their own. */
function RoomList({
  rows,
  label,
}: {
  rows: readonly { person: Person; answer: CalendarAnswer | undefined }[];
  label: string;
}) {
  const t = useText("calendar");
  return (
    <section>
      <GroupHeading count={String(rows.length)}>{label}</GroupHeading>
      <ul className="cal-guest-list" role="list" aria-label={label}>
        {rows.map(({ person, answer }) => (
          <li className="cal-guest-row" key={person.address}>
            <GuestAvatar person={person} answer={groupOf(answer ?? "none")} />
            <GuestWords person={person} />
            <span className="cal-guest-answer">{t("edit.guestAnswer", { answer: answer ?? "none" })}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function EventInvitees({
  guests,
  organizer,
  confirmed,
}: {
  guests: readonly CalendarInvitee[];
  organizer: CalendarEventRecord["organizer"];
  confirmed: CalendarEventRecord | undefined;
}) {
  const t = useText("calendar");
  const [open, setOpen] = useState(false);
  const details = useId();
  const summary = useId();
  const title = t("edit.invitees");
  const sent = new Map(sentInvitees(confirmed).map(({ address, answer }) => [keyOf(address), answer]));
  /* A room or a resource is booked, not invited: listed apart, and out of the guests' counts. */
  const rooms = guests.filter(({ resource }) => resource === true);
  const roomRows = rooms.map((person) => ({ person, answer: sent.get(keyOf(person.address)) }));
  /* One guest per address key: two spellings of one address are one seat. */
  const seats = new Map<string | number, CalendarInvitee>();
  guests.forEach((person, index) => {
    if (person.resource === true) return;
    const key = keyOf(person.address);
    seats.set(key ?? index, person);
  });
  const guestRows = [...seats.values()].map((person) => ({
    person,
    answer: sent.get(keyOf(person.address)),
    organizer: false,
    optional: person.role === "optional",
  }));
  const compactCounts = GROUPS.flatMap((group) => {
    const count = guestRows.filter(({ answer }) => answer === group).length;
    return count ? [`${count} ${t("edit.guestAnswer", { answer: group })}`] : [];
  });
  const optionalCount = guestRows.filter(({ optional }) => optional).length;
  if (optionalCount) compactCounts.push(`${optionalCount} ${t("edit.optional")}`);
  /* People who never answered count in the description, not in the visible note. */
  const pendingCount = guestRows.filter(({ answer }) => answer === undefined).length;
  const description = [
    ...compactCounts,
    ...(pendingCount ? [`${pendingCount} ${t("edit.guestPending")}`] : []),
  ].join(" · ");
  const people = organizer
    ? [
        {
          person: organizer,
          answer: sent.get(keyOf(organizer.address)),
          organizer: true,
          optional: false,
        },
        ...guestRows,
      ]
    : guestRows;

  return (
    <div className="cal-guest-disclosure">
      <button
        type="button"
        className="oh-control cal-guest-toggle"
        aria-label={title}
        aria-describedby={description ? summary : undefined}
        aria-controls={details}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="cal-guest-summary">
          <span className="cal-guest-faces">
            {guestRows.slice(0, 5).map(({ person, answer }) => (
              <GuestAvatar key={person.address} person={person} answer={groupOf(answer ?? "none")} compact />
            ))}
          </span>
          {compactCounts.length > 0 && (
            <span id={pendingCount ? undefined : summary} className="oh-ecard-note">
              {compactCounts.join(" · ")}
            </span>
          )}
        </span>
        <Icon name="down" size={16} className="cal-guest-chevron" />
      </button>
      {pendingCount > 0 && (
        <span id={summary} className="oh-vh">
          {description}
        </span>
      )}
      <div id={details} role="region" aria-label={title} className="cal-guest-groups" hidden={!open}>
        {open &&
          [...GROUPS, "pending" as const].map((group) => {
            const members = people.filter(
              ({ answer, organizer }) => (answer ?? (organizer ? "none" : "pending")) === group,
            );
            if (!members.length) return null;
            const label =
              group === "pending" ? t("edit.guestPending") : t("edit.guestAnswer", { answer: group });
            return (
              <section key={group}>
                <GroupHeading count={String(members.length)}>{label}</GroupHeading>
                <ul className="cal-guest-list" role="list" aria-label={label}>
                  {members.map(({ person, answer, organizer, optional }) => (
                    <li className="cal-guest-row" key={person.address}>
                      <GuestAvatar person={person} answer={groupOf(answer ?? "none")} />
                      <GuestWords person={person} optional={optional ? t("edit.optional") : undefined} />
                      <span className="cal-guest-answer">
                        {group === "pending" ? label : t("edit.guestAnswer", { answer: answer ?? "none" })}
                        {organizer && <small className="cal-guest-meta">{t("edit.guestOrganizer")}</small>}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        {open && roomRows.length > 0 && <RoomList rows={roomRows} label={t("edit.guestRooms")} />}
      </div>
    </div>
  );
}
