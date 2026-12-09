import { describe, expect, it } from "vitest";
import { composePlan, EMPTY_COMPOSE } from "../../src/writing/compose.js";
import { canSend } from "../../src/writing/mail-send.js";

const recipient = { name: null, address: "workshop@example.invalid" };
const idle = { phase: "idle" } as const;

describe("recipient requirements for Send", () => {
  it.each([
    ["a new letter", "Cc", null, "cc"],
    ["a new letter", "Bcc", null, "bcc"],
    ["an edited reply", "Cc", "parent", "cc"],
    ["an edited reply", "Bcc", "parent", "bcc"],
  ] as const)("admits %s with only %s recipients", (_, _label, inReplyTo, row) => {
    expect(
      canSend(idle, {
        kind: "mail_send",
        inReplyTo,
        body: "The workshop plans are ready.",
        mailboxId: "mailbox",
        to: [],
        [row]: [recipient],
      }),
    ).toBe(true);
  });

  it("refuses the whole message when a copy field contains an unfinished address", () => {
    const { mutation } = composePlan(
      { ...EMPTY_COMPOSE, body: "The workshop plans are ready.", cc: "unfinished", bcc: recipient.address },
      "mailbox",
    );

    expect(mutation.to).toEqual([]);
    expect(mutation.cc).toEqual([]);
    expect(mutation.bcc).toEqual([]);
    expect(canSend(idle, mutation)).toBe(false);
  });
});
