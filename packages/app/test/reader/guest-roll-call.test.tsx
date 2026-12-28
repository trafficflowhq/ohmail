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
const FIVE = ["North", "East", "South", "West", "Lake"].map(guest);

function shown(invitees: Parameters<typeof InvitationGuests>[0]["invitees"]) {
  render(
    <TextProvider locale="en" messages={messages} timeZone="Europe/Zurich">
      <InvitationGuests invitees={invitees} />
    </TextProvider>,
  );
  return screen.getByRole("button");
}

it("the extra invitees arrive in the empty polite region the button controls", () => {
  const button = shown(FIVE);
  button.focus();
  const controls = button.getAttribute("aria-controls") ?? "";
  const live = document.getElementById(controls);
  expect(live).not.toBeNull();
  expect(live?.getAttribute("aria-live")).toBe("polite");
  expect(live?.getAttribute("aria-atomic")).toBe("true");
  expect(live?.textContent).toBe("");

  fireEvent.click(button);
  expect(document.getElementById(controls)).toBe(live);
  expect(live?.textContent).toBe("West, Lake");
  expect(document.activeElement).toBe(button);
  expect(document.body.textContent).toBe("North, East, South, West, Lake Show fewer invitees");
});

it("closing empties the same region and the button says and 2 more again", () => {
  const button = shown(FIVE);
  const controls = button.getAttribute("aria-controls") ?? "";
  fireEvent.click(button);
  fireEvent.click(screen.getByRole("button"));
  expect(document.getElementById(controls)?.textContent).toBe("");
  expect(document.body.textContent).toBe("North, East, South and 2 more");
});

it("three invitees are plain text with no region and no button", () => {
  render(
    <TextProvider locale="en" messages={messages} timeZone="Europe/Zurich">
      <InvitationGuests invitees={FIVE.slice(0, 3)} />
    </TextProvider>,
  );
  expect(screen.queryByRole("button")).toBeNull();
  expect(document.querySelector("[aria-live]")).toBeNull();
  expect(document.body.textContent).toBe("North, East, South");
});
