import { describe, expect, it, vi } from "vitest";
import type { MailboxId } from "@ohmail/app-logic/mailboxes/connect/types";
import { NONE } from "../../src/host/index.js";
import { mailboxRosterOver } from "../../src/host/roster-wire.js";

/** The answer to "Send as …?" over a host's own door: the desktop's window and a paired phone share this roster. */
const ID = "mbx-1" as MailboxId;
const requests = { list: async () => [], resync: async () => undefined };

describe("a host's roster and the question about the sender name", () => {
  it("a host with no door for the answer asks nothing", () => {
    expect(mailboxRosterOver(requests, false, NONE).answerSenderName).toBe(NONE);
  });

  it("hands on yes or no, and answers what stands on the mailbox", async () => {
    const answerSenderName = vi.fn(async (_id: string, use: boolean) =>
      use ? { displayName: "Mila Brunner" } : {},
    );
    const { answerSenderName: answer } = mailboxRosterOver({ ...requests, answerSenderName }, false, NONE);
    if (answer === NONE) throw new Error("this host has the door");
    expect(await answer(ID, true)).toEqual({ ok: true, value: { displayName: "Mila Brunner" } });
    expect(await answer(ID, false)).toEqual({ ok: true, value: { displayName: null } });
    expect(answerSenderName.mock.calls).toEqual([
      [ID, true],
      [ID, false],
    ]);
  });

  it("a refusal is an answer, never a throw", async () => {
    const refuses = async () =>
      Promise.reject(Object.assign(new Error("no"), { status: 409, code: "conflict" }));
    const { answerSenderName: answer } = mailboxRosterOver(
      { ...requests, answerSenderName: refuses },
      false,
      NONE,
    );
    if (answer === NONE) throw new Error("this host has the door");
    expect(await answer(ID, false)).toMatchObject({ ok: false, refusal: { status: 409, code: "conflict" } });
  });
});
