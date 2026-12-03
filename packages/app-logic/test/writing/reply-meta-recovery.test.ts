/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it } from "vitest";
import { readReplyMeta, writeReplyMeta } from "@ohmail/app-logic/writing/mail-send";

beforeEach(() => {
  window.localStorage.clear();
});

describe("reply recovery metadata", () => {
  it("keeps an unfinished recipient line through a reload", () => {
    writeReplyMeta(
      "message-1",
      {
        envelope: {
          mailboxId: "mailbox-1",
          subject: "Re: meeting",
          to: [],
          cc: [],
          bcc: [],
        },
        envelopeText: { to: "person@example.invalid, half typed", cc: "", bcc: "" },
      },
      "account-1",
    );

    expect(readReplyMeta("message-1", "account-1").envelopeText).toEqual({
      to: "person@example.invalid, half typed",
      cc: "",
      bcc: "",
    });
  });
});
