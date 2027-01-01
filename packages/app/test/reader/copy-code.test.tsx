// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CopyCode } from "../../src/reader/CopyCode.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import readerEn from "../../messages/reader.en.json" with { type: "json" };

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(cleanup);

/** What the button hands over for a letter's words, or null where it does not stand. */
function handed(text: string): string | null {
  const calls: string[] = [];
  render(
    <TextProvider locale="en" messages={readerEn as unknown as Messages} timeZone="Europe/Zurich">
      <CopyCode text={text} copy={async (code) => calls.push(code) > 0} />
    </TextProvider>,
  );
  const button = screen.queryByRole("button", { name: "Copy code" });
  if (button !== null) fireEvent.click(button);
  cleanup();
  return button === null ? null : calls.join("|");
}

describe("the button that copies a letter's code", () => {
  it.each([
    ["one run", "Your verification code is 482913.", "482913"],
    ["two groups of three", "Your code is 482 913.", "482913"],
    ["two groups of three with a dash", "Your code is 482-913.", "482913"],
    ["two groups of four", "Your verification code is 1234 5678. Enter it within five minutes.", "12345678"],
    ["two groups of four in German", "Ihr Code lautet 1234 5678.", "12345678"],
    ["two groups of four with a dash", "Your code is 1234-5678.", "12345678"],
    ["three groups of three", "PIN: 123 456 789", "123456789"],
    ["groups that stand before the word", "1234 5678 is your code", "12345678"],
    ["groups before the word in German", "1234-5678 ist Ihr Bestätigungscode", "12345678"],
    ["three and three on a line of their own", "Enter this:\n\n482 913\n\nThanks", "482913"],
    ["a code beside a help line", "Enter this code to sign in\n\n482913\n\nHelpline\n800 555 123", "482913"],
    ["a code before a help line in one sentence", "Your code is 482913. 800 555 123 is our number", "482913"],
    ["a code beside a span of years", "Enter this code\n\n482913\n\n2026-2027", "482913"],
    ["a code before a length of time in three digits", "Your code is 482913 120 seconds left", "482913"],
    ["a code before a length of time", "Your code: 482913 10 minutes", "482913"],
  ])("hands over the whole of it: %s", (_, text, code) => expect(handed(text)).toBe(code));

  it.each([
    ["four groups of four", "Your code is 1234 5678 9012 3456."],
    ["a date behind the word", "Your code: 2026-12-31"],
    ["two different codes", "Your code is 482913. Your PIN is 1122."],
    [
      "a help line on a line of its own",
      "Tu código de verificación es 482913.\n\nAtención al cliente\n900 123 456",
    ],
    ["a service number in two groups", "Verwende 638194 als Bestätigungscode.\n\nHotline\n0848 1234"],
    ["a span of years on a line of its own", "Use 482913 to sign in.\n\n2026-2027"],
    ["a code that runs into a length of time", "Your code is 482 913 300 seconds left"],
    ["a code that runs into an hour", "Your code is 4829 1230 Uhr"],
    ["two groups of five", "Your recovery code is 48291 35702."],
    ["two groups of six", "Your recovery code is 482913 570246."],
    ["digits before a letter", "Your code is 482-913-X"],
  ])("does not stand where a part would be copied: %s", (_, text) => expect(handed(text)).toBeNull());
});
