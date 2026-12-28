import type { EngineMessage } from "@ohmail/wire";
import { correspondentName } from "@ohmail/app-logic/text/format";
import { displayAddressee } from "@ohmail/app-logic/text/idn";
import { contactAddressKey } from "@ohmail/app-logic/calendar/beside";

/** A voice's shown name: its name when it has one, else the address with the domain read for humans. */
export function readerName(person: { name?: string | null; address: string }): string {
  return displayAddressee(correspondentName(person), person.address);
}

export const nameOf = (m: EngineMessage): string => readerName(m.from);

/** Who is in a conversation, oldest voice first: the account's own addresses are not among them. */
export function conversationPeople(
  messages: readonly EngineMessage[],
  ownAddresses: readonly string[],
): { name: string; address: string }[] {
  const key = (address: string): string => contactAddressKey(address) ?? address;
  const own = new Set(ownAddresses.map(key));
  const heard = new Map<string, { address: string; name?: string }>();
  for (const m of messages) {
    for (const author of m.authors?.length ? m.authors : [m.from]) {
      const k = key(author.address);
      if (own.has(k)) continue;
      const entry = heard.get(k) ?? { address: author.address };
      entry.address = author.address;
      const name = correspondentName(author);
      if (name) entry.name = name;
      heard.set(k, entry);
    }
  }
  return [...heard.values()].map((entry) => ({
    name: displayAddressee(entry.name, entry.address),
    address: entry.address,
  }));
}
