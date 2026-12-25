/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { InvitationGuests } from "../../src/reader/InvitationGuests.js";
import { TextProvider } from "../../src/text/index.js";
import messages from "../../messages/reader-invitation.en.json" with { type: "json" };

afterEach(cleanup);

function guest(name: string) {
  return { name, address: "", role: "required" as const, answer: "none" as const };
}
const FOUR = [guest("North"), guest("East"), guest("South"), guest("West")];

function shown(invitees: Parameters<typeof InvitationGuests>[0]["invitees"]) {
  render(
    <TextProvider locale="en" messages={messages} timeZone="Europe/Zurich">
      <InvitationGuests invitees={invitees} />
    </TextProvider>,
  );
  return screen.getByRole("button");
}

it("the guest button shows it is open once all invitees appear, and closed again after", () => {
  const button = shown(FOUR);
  expect(button.textContent).toBe("and 1 more");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(document.body.textContent).not.toContain("West");

  fireEvent.click(button);
  expect(screen.getByRole("button").textContent).toBe("Show fewer invitees");
  expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("true");
  expect(document.body.textContent).toContain("West");

  fireEvent.click(screen.getByRole("button"));
  expect(screen.getByRole("button").textContent).toBe("and 1 more");
  expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("false");
  expect(document.body.textContent).not.toContain("West");
});

it("three invitees need no button at all", () => {
  render(
    <TextProvider locale="en" messages={messages} timeZone="Europe/Zurich">
      <InvitationGuests invitees={FOUR.slice(0, 3)} />
    </TextProvider>,
  );
  expect(screen.queryByRole("button")).toBeNull();
  expect(document.body.textContent).toContain("North, East, South");
});
