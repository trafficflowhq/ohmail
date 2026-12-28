import type { OhboxListModel } from "@ohmail/app-logic/ohbox";
import { recipientIndex, whoOf } from "@ohmail/app-logic/ohbox/people";
import { correspondentName } from "@ohmail/app-logic/text/format";
import type { OhboxRow } from "@ohmail/client-engine";
import type { OhboxBeside } from "./beside.js";
/**
 * WHAT A ROW SAYS, from its letters: who it speaks for, their circles, and what a screen reader hears. Pure: the
 * names come through the shell's words, the voices from the model.
 */
import type { EngineMessage } from "@ohmail/wire";
import type { RowPerson } from "@ohmail/ui/mail";

/**
 * The row's circles: everybody in the conversation, its voices first, the account's own in its place; the lead and one
 * other, and from three the lead and a small circle counting everybody after it ("+2"). `names` is everybody whole for the circles' name, `you`
 * standing for the account's own ("3 people: Giulia Rossi, Ben Arnold and you"); null where there is one person.
 */
/* One list format a language, made on first use: a row's draw made one a row before. A host without the constructor
   gets a plain join, and the fallback output is never cached. */
const LISTS = new Map<string, Intl.ListFormat>();
export function rowList(locale: string, parts: string[]): string {
  if (parts.length < 2) return parts[0] ?? "";
  if (typeof Intl.ListFormat !== "function") return parts.join(", ");
  let list = LISTS.get(locale);
  if (list === undefined) {
    list = new Intl.ListFormat(locale, { type: "conjunction" });
    LISTS.set(locale, list);
  }
  return list.format(parts);
}

export function peopleOf(
  all: readonly { letter: EngineMessage; you: boolean }[],
  name: (m: EngineMessage) => string,
  you: string,
  locale: string,
): { people: RowPerson[]; more: number; count: number; names: string | null } {
  const people = all.slice(0, 2).map((p) => ({ name: name(p.letter), address: p.letter.from.address }));
  const said = all.map((p) => (p.you ? you : name(p.letter)));
  /* The product's English joins a list without a comma before "and", as its sentences do. */
  const names = all.length > 1 ? rowList(locale === "en" ? "en-GB" : locale, said) : null;
  /* From three people on, the small circle counts everybody after the lead. */
  return { people, more: all.length >= 3 ? all.length - 1 : 0, count: all.length, names };
}

/** What follows the row's name, as the shipped row says it: when it arrived, unread or read, the marks, the file. */
export function spokenOf(parts: {
  when?: string | null;
  unread: string | null;
  marks: string | null;
  file: string | null;
  identity?: string;
}): string {
  return [parts.when ?? null, parts.unread, parts.marks, parts.file, parts.identity ?? null]
    .filter((p): p is string => p !== null && p !== "")
    .join(" · ");
}

export function rowPeople(
  voices: ReturnType<OhboxListModel["groupVoices"]>,
  all: ReturnType<OhboxListModel["groupPeople"]>,
  row: OhboxRow,
  w: OhboxBeside["words"],
  sent: ReturnType<OhboxBeside["words"]["sentTo"]>,
  you: string,
  locale: string,
) {
  const face = row.face;
  const who = whoOf(voices, w.name, w.address, sent);
  const to = sent !== null ? face.to[0] : undefined;
  /* A mailer that writes the address into the name field leaves no name behind, so the address is what the row says. */
  const name = to ? correspondentName(to) : "";
  const lead = to === undefined ? -1 : recipientIndex(all, to.address);
  const ordered = lead > 0 ? [all[lead]!, ...all.slice(0, lead), ...all.slice(lead + 1)] : all;
  const everybody = peopleOf(ordered, w.name, you, locale);
  const alone = to !== undefined && everybody.count === 1 ? to : undefined;
  /* The one readable address, formed once: a lone circle has no name of its own, and a named recipient's row shows
     the address only when the name did not already say it. */
  const readable =
    to && (alone !== undefined || (name && face.to.length === 1)) ? w.mailbox(to.address) : undefined;
  const people =
    alone === undefined
      ? everybody.people
      : [{ name: name || readable || alone.address, address: alone.address }];
  /* "Me → name" says the one it went to by address too, as a sender's row does; not for several. */
  const sentAddress = to && name && face.to.length === 1 && name !== readable ? readable : undefined;
  return { who, people, everybody, sentAddress };
}
