import { describe, expect, it } from "vitest";
import type { MailState } from "@ohmail/app-logic/mail-state/mail-state";
import type { Text } from "../../src/text/index.js";
import { mailboxNotice } from "../../src/frame/mailbox-press.js";

/** A translation stub that says the key back, so the notice's words cost nothing here. */
const t = ((key: string) => key) as unknown as Text;

function blockedMailbox(reason: string, minutes: number): MailState {
  return { key: "blocked", mailboxId: "b", reason, minutes } as unknown as MailState;
}

describe("a hidden folder warning comes back when the reason changes", () => {
  it("gives the folder warning and the full mailbox different ids", () => {
    const folders = mailboxNotice("mailboxSync", blockedMailbox("organizer_folders_unavailable", 31), t);
    const full = mailboxNotice("mailboxSync", blockedMailbox("mailbox_full", 31), t);
    expect(folders.id).not.toBe(full.id);
  });

  it("keeps the same id while the minutes of one reason grow", () => {
    const atThirtyOne = mailboxNotice("mailboxSync", blockedMailbox("mailbox_full", 31), t);
    const atThirtyTwo = mailboxNotice("mailboxSync", blockedMailbox("mailbox_full", 32), t);
    expect(atThirtyTwo.id).toBe(atThirtyOne.id);
  });
});
