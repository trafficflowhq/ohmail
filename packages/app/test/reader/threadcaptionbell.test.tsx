/** @vitest-environment jsdom */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { letter, mountReader } from "./support/mail.js";

/**
 * The conversation's name for the keyboard: a thread with no readable subject (none at all, or only a zero-width
 * character) is named by its message count, and one with a subject keeps it.
 */

const zeroWidth = String.fromCharCode(0x200b);

function fixture(subject: string) {
  return ["a", "b"].map((id, i) =>
    letter(id, {
      subject,
      threadId: "t1",
      date: new Date(Date.UTC(2026, 10, 11 + i, 9)).toISOString(),
    }),
  );
}

afterEach(cleanup);

describe("a conversation without a readable subject", () => {
  it("names the scroller by the message count when the subject is empty", () => {
    mountReader({ letters: fixture(""), open: "a" });
    expect(screen.getByRole("region", { name: "2 messages in this conversation" })).toBe(
      document.querySelector("[data-reading-scroll]"),
    );
  });

  it("names it by the count when the subject holds only a zero-width character", () => {
    mountReader({ letters: fixture(zeroWidth), open: "a" });
    expect(screen.getByRole("region", { name: "2 messages in this conversation" })).toBe(
      document.querySelector("[data-reading-scroll]"),
    );
  });

  it("keeps the subject as the name when the subject has words", () => {
    mountReader({ letters: fixture("Kiln schedule"), open: "a" });
    expect(screen.getByRole("region", { name: "Kiln schedule" })).toBe(
      document.querySelector("[data-reading-scroll]"),
    );
  });
});
