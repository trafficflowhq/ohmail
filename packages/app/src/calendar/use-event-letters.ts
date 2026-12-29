import { eventLetters } from "@ohmail/app-logic/calendar/beside";
import { isProtected, placeOfFolder } from "@ohmail/app-logic/reader";
import { usePresentedMirror } from "@ohmail/app-logic/reading";
import type { FolderEntity, MessageDTO } from "@ohmail/wire";
import { useMemo } from "react";
import { useFrame } from "../frame/commands.js";
import { locationOfMailView } from "../frame/route.js";
import { useFound } from "../frommail/use-found.js";
import { NONE } from "../host/index.js";
import type { CalendarEventFace } from "./faces.js";

export function useEventLetters(event: CalendarEventFace | undefined) {
  const { host } = useFrame();
  const mirror = usePresentedMirror();
  const port = host.wires.calendar;
  const uid =
    !event || event.viewOnly || port === NONE
      ? undefined
      : port.events().find(({ record }) => record.id === event.recordId)?.record.uid;
  const fromMail = useFound(uid ? port : NONE);
  const stamp = mirror?.stampOf("message");
  const letters = useMemo(() => {
    if (!uid || !mirror || stamp === undefined) return [];
    const matched = fromMail?.rows.filter((row) => row.alreadyOn?.event === event?.recordId) ?? [];
    const all = mirror.list<MessageDTO>("message");
    const messages = matched.length ? all : all.filter((letter) => !!letter.invitation);
    return eventLetters(
      uid,
      messages,
      (letter) =>
        !isProtected(letter) &&
        (letter.invitation?.calendarEventId === event?.recordId ||
          matched.some((row) => row.messageId === letter.id && row.mailboxId === letter.mailboxId)),
    );
  }, [mirror, stamp, uid, fromMail, event?.recordId]);
  const openLetter = useOpenCalendarLetter();
  const links = letters.flatMap((letter) => {
    const open = openLetter(letter);
    return open ? [{ ...letter, open }] : [];
  });
  return { letters, links };
}

export function useCalendarLetter(id: string | undefined, mailboxId: string | undefined) {
  const { host } = useFrame();
  const mirror = usePresentedMirror();
  const openLetter = useOpenCalendarLetter();
  if (id === undefined || host.capabilities.products !== "both") return undefined;
  const letter = mirror?.get<MessageDTO>("message", id);
  if (!letter || letter.mailboxId !== mailboxId) return undefined;
  const open = !isProtected(letter) ? openLetter(letter) : undefined;
  return open ? { subject: letter.subject, open } : undefined;
}

/** The way to a letter by its id, or nothing where it is not here. */
export function useLetterWay() {
  const mirror = usePresentedMirror();
  const openLetter = useOpenCalendarLetter();
  return (id: string) => {
    const letter = mirror?.get<MessageDTO>("message", id);
    return letter && openLetter(letter);
  };
}

function useOpenCalendarLetter() {
  const { host, commands } = useFrame();
  const mirror = usePresentedMirror();
  return (letter: MessageDTO) => {
    const view = locationOfMailView(placeOfFolder(letter.folder));
    // A Screener view lists no letter, so its address drops the open id: the letter is only reachable in History.
    const direct = view && view.place !== "screener" ? view : null;
    const folder = view
      ? undefined
      : mirror
          ?.list<FolderEntity>("folder")
          .find((folder) => folder.mailboxId === letter.mailboxId && folder.name === letter.folder);
    const to =
      direct ??
      (folder ? { place: "folder" as const, sub: folder.id } : null) ??
      // No view and no folder entry: History holds every letter still on the device.
      (host.capabilities.products === "both" && host.features.places.history !== NONE
        ? { place: "history" as const, sub: null }
        : view);
    return to ? () => commands.go({ ...to, open: letter.id }, { entered: true }) : undefined;
  };
}
