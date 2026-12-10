import { localStorageDoor } from "@ohmail/app-logic/storage/durable";
import { mailboxChipKey } from "@ohmail/app-logic/storage/persisted-ui";
import type { StorageScope } from "@ohmail/app-logic/storage/scope";

const storage = localStorageDoor("reader.subject");

/** List rows name the receiving mailbox only where the person switched it on. */
export function readMailboxChip(scope: StorageScope): boolean {
  return storage.get(mailboxChipKey(scope)) === "on";
}

export function writeMailboxChip(scope: StorageScope, on: boolean): void {
  storage.set(mailboxChipKey(scope), on ? "on" : "off");
}
