import type { EngineMessage } from "@ohmail/wire";

export const nameOf = (m: EngineMessage): string => m.from.name?.trim() || m.from.address;

/** Who is in a conversation, oldest voice first: the account's own addresses are not among them. */
export function conversationPeople(
  messages: readonly EngineMessage[],
  ownAddresses: readonly string[],
): { name: string; address: string }[] {
  const key = (address: string): string => address.trim().toLowerCase();
  const own = new Set(ownAddresses.map(key));
  return [
    ...new Map(
      messages
        .filter((m) => !own.has(key(m.from.address)))
        .map((m) => [key(m.from.address), { name: nameOf(m), address: m.from.address }]),
    ).values(),
  ];
}
