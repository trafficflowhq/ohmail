import { arrivalMs } from "@ohmail/client-engine";
import type { MessageDTO } from "@ohmail/wire";

type InvitationLetter = Pick<MessageDTO, "id" | "subject" | "folder" | "date" | "sortAt" | "invitation"> &
  Partial<Pick<MessageDTO, "arrivedAt">>;

/** Invitation letters already held in this account's presented mirror, newest first. */
export function eventLetters<T extends InvitationLetter>(
  uid: string,
  messages: readonly T[],
  also?: (message: T) => boolean,
): T[] {
  if (!uid) return [];
  const stamp = (message: InvitationLetter) => arrivalMs(message) ?? Number.NEGATIVE_INFINITY;
  return messages
    .filter((message) => message.invitation?.uid === uid || also?.(message))
    .sort((a, b) => stamp(b) - stamp(a) || a.id.localeCompare(b.id));
}
