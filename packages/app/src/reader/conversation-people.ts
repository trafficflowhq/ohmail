import type { EngineMessage } from "@ohmail/wire";

export const nameOf = (m: EngineMessage): string => m.from.name?.trim() || m.from.address;

/** Who is in a conversation, oldest voice first: the account's own addresses are not among them. */
export function conversationPeople(
  messages: readonly EngineMessage[],
  ownAddresses: readonly string[],
): { name: string; address: string }[] {
  const key = (address: string): string => address.trim().toLowerCase();
  const own = new Set(ownAddresses.map(key));
  const heard = new Map<string, { address: string; name?: string }>();
  for (const m of messages) {
    const k = key(m.from.address);
    if (own.has(k)) continue;
    const entry = heard.get(k) ?? { address: m.from.address };
    entry.address = m.from.address;
    const name = m.from.name?.trim();
    if (name) entry.name = name;
    heard.set(k, entry);
  }
  return [...heard.values()].map((entry) => ({ name: entry.name ?? entry.address, address: entry.address }));
}
