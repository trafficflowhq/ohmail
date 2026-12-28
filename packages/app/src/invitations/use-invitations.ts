/**
 * THE INVITATIONS ON THIS VERSION: the occurrences from today to the last day the device holds, and the letters
 * whose invitation no calendar holds, worked into the groups again whenever the mirror moves. Nothing is kept: a cancel that arrives while a row is open is drawn at once.
 */
import { useEffect, useMemo, useState } from "react";
import { isoOfDay, nowIn, readerZones, type CalendarPort } from "@ohmail/app-logic/calendar";
import {
  invitationsInWindow,
  letterInvitations,
  type InvitationGroups,
  type InvitationRow,
} from "@ohmail/app-logic/calendar/invitations";
import { usePresentedMirror } from "@ohmail/app-logic/reading";
import { useDayClock } from "@ohmail/app-logic/session/day-clock";
import type { EngineMessage } from "@ohmail/wire";
import { ownAddressesOf } from "@ohmail/app-logic/mail-state";
import { useFrame } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useTimeZone } from "../text/index.js";
import { useSources } from "../calendar/where.js";

/** A mailbox's facts as far as an address is read from them: the host hands them in untyped. */
function hasAddress(f: unknown): f is { address: string; addressIsOwn?: boolean } {
  return typeof f === "object" && f !== null && typeof (f as { address?: unknown }).address === "string";
}

/** The account's own addresses, as the server counts them; none while the host cannot say. */
export function useOwnAddresses(): readonly string[] {
  const { host } = useFrame();
  const read = host.reads.mailboxes;
  const [own, setOwn] = useState<readonly string[]>([]);
  useEffect(() => {
    if (read === NONE) return;
    let live = true;
    read().then(
      (facts) => live && setOwn(ownAddressesOf(facts.filter(hasAddress))),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [read]);
  return own;
}

export const GROUPS = ["toAnswer", "changed", "unsupported", "answered"] as const;

export interface Invitations {
  readonly groups: InvitationGroups;
  readonly today: string;
  readonly sources: ReturnType<typeof useSources>;
}

const NO_LETTERS: readonly EngineMessage[] = [];

/** The account's letters, where this app shows mail: an invitation in one is answered there. */
function useLetters(): readonly EngineMessage[] {
  const { host } = useFrame();
  const mirror = usePresentedMirror();
  const mail = host.capabilities.products === "both";
  const stamp = mirror?.stampOf("message");
  return useMemo(
    () => (mail && mirror && stamp !== undefined ? mirror.list<EngineMessage>("message") : NO_LETTERS),
    [mail, mirror, stamp],
  );
}

const byDay = (a: InvitationGroups["toAnswer"][number], b: InvitationGroups["toAnswer"][number]) => {
  if (a.day !== b.day) return a.day < b.day ? -1 : 1;
  if (a.orderMs !== undefined && b.orderMs !== undefined) return a.orderMs - b.orderMs;
  return (a.when?.startMinute ?? -1) - (b.when?.startMinute ?? -1);
};

/** Merges the calendar's rows and the letter rows, each already ordered, keeping the calendar's own order on ties. */
function mergeOrdered(cal: readonly InvitationRow[], letters: readonly InvitationRow[]): InvitationRow[] {
  const merged: InvitationRow[] = [];
  let at = 0;
  for (const row of cal) {
    while (at < letters.length && byDay(letters[at], row) < 0) {
      merged.push(letters[at]);
      at += 1;
    }
    merged.push(row);
  }
  while (at < letters.length) {
    merged.push(letters[at]);
    at += 1;
  }
  return merged;
}

function withLetters(groups: InvitationGroups, letters: readonly InvitationRow[]): InvitationGroups {
  if (letters.length === 0) return groups;
  const waiting = letters.filter((row) => row.answer === "none");
  return {
    ...groups,
    toAnswer: mergeOrdered(groups.toAnswer, waiting),
    answered: mergeOrdered(
      groups.answered,
      letters.filter((row) => row.answer !== "none"),
    ),
    waiting: groups.waiting + waiting.length,
  };
}

export function useInvitations(port: CalendarPort | typeof NONE): Invitations | null {
  const sources = useSources(port);
  const own = useOwnAddresses();
  const letters = useLetters();
  const zone = useTimeZone();
  useDayClock(null, zone); // a wake only: the day-turn re-renders, the reads below stay fresh
  const zones = readerZones();
  const now = nowIn(Date.now(), zone, zones);
  const today = now === null ? null : isoOfDay(now.day);
  const daysAhead = port === NONE || today === null ? null : port.held().window.daysAhead;
  const groups = useMemo(() => {
    if (port === NONE || today === null || daysAhead === null) return null;
    return invitationsInWindow({
      events: sources.events,
      calendars: sources.calendars,
      daysAhead,
      connections: sources.connections,
      ownAddresses: own,
      todayKey: today,
      zone,
      zones,
    });
  }, [port, daysAhead, sources.events, sources.calendars, sources.connections, own, today, zone, zones]);
  return useMemo(() => {
    if (groups === null || today === null) return null;
    const mailed = letterInvitations({
      letters,
      events: sources.events,
      ownAddresses: own,
      todayKey: today,
      zone,
      zones,
    });
    return { groups: withLetters(groups, mailed), today, sources };
  }, [groups, sources, own, letters, today, zone, zones]);
}
