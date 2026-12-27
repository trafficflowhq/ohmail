import type { EngineMessage } from "@ohmail/wire";
import { displayAddressee } from "@ohmail/app-logic/text/idn";

/** A voice's shown name: its name when it has one, else the address with the domain read for humans. */
export function readerName(person: { name?: string | null; address: string }): string {
  return displayAddressee(person.name?.trim(), person.address);
}

export const nameOf = (m: EngineMessage): string => readerName(m.from);

/** Who is in a conversation, oldest voice first: the account's own addresses are not among them. */
export function conversationPeople(
  messages: readonly EngineMessage[],
  ownAddresses: readonly string[],
): { name: string; address: string }[] {
  const key = (address: string): string => address.trim().toLowerCase();
  const own = new Set(ownAddresses.map(key));
  const heard = new Map<string, { address: string; name?: string }>();
  for (const m of messages) {
    for (const author of m.authors?.length ? m.authors : [m.from]) {
      const k = key(author.address);
      if (own.has(k)) continue;
      const entry = heard.get(k) ?? { address: author.address };
      entry.address = author.address;
      const name = author.name?.trim();
      if (name) entry.name = name;
      heard.set(k, entry);
    }
  }
  return [...heard.values()].map((entry) => ({ name: readerName(entry), address: entry.address }));
}
