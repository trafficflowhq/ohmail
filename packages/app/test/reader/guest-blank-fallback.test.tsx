/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { InvitationGuests } from "../../src/reader/InvitationGuests.js";
import { TextProvider } from "../../src/text/index.js";
import messages from "../../messages/reader-invitation.en.json" with { type: "json" };

afterEach(cleanup);

function guest(name: string, address: string) {
  return { name, address, role: "required" as const, answer: "none" as const };
}

function shown(invitees: Parameters<typeof InvitationGuests>[0]["invitees"]) {
  render(
    <TextProvider locale="en" messages={messages} timeZone="Europe/Zurich">
      <InvitationGuests invitees={invitees} />
    </TextProvider>,
  );
}

it("a blank display name falls back to the address instead of printing empty", () => {
  shown([guest("Alex", "alex@example.org"), guest("  ", "team@example.org"), guest("Jo", "jo@example.org")]);
  expect(document.body.textContent).toContain("Alex, team@example.org, Jo");
  expect(screen.queryByRole("button")).toBeNull();
});

it("an all-space name keeps the fallback address on every side of the expand", () => {
  const invitees = [
    guest("Alex", "alex@example.org"),
    guest("  ", "team@example.org"),
    guest("Jo", "jo@example.org"),
    guest("\u00a0", "west@example.org"),
  ];
  shown(invitees);

  const button = screen.getByRole("button");
  expect(button.textContent).toBe("and 1 more");
  fireEvent.click(button);

  const opened = document.body.textContent ?? "";
  expect(opened.match(/team@example\.org/g)).toHaveLength(1);
  expect(opened.match(/west@example\.org/g)).toHaveLength(1);
  expect(opened).toContain("Alex, team@example.org, Jo, west@example.org");
  expect(screen.getByRole("button").textContent).toBe("Show fewer invitees");

  fireEvent.click(screen.getByRole("button"));
  const closed = document.body.textContent ?? "";
  expect(closed.match(/team@example\.org/g)).toHaveLength(1);
  expect(closed).toContain("Alex, team@example.org, Jo");
  expect(closed).not.toContain("west@example.org");
  expect(screen.getByRole("button").textContent).toBe("and 1 more");
});
