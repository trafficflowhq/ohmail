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
  const view = render(
    <TextProvider locale="en" messages={messages} timeZone="Europe/Zurich">
      <InvitationGuests invitees={invitees} />
    </TextProvider>,
  );
  return { container: view.container, button: screen.getByRole("button") };
}

it("guests sharing a name are told apart by their addresses", () => {
  const { container, button } = shown([
    guest("Alex Kim", "user0@example.invalid"),
    guest("Jo", "user1@example.invalid"),
    guest("Lee", "user2@example.invalid"),
    guest("Alex Kim", "user3@example.invalid"),
  ]);
  const hidden = [...container.querySelectorAll("span.oh-vh")];
  expect(hidden.length).toBeGreaterThan(0);
  expect(hidden[0]?.textContent?.trim()).toBe("(user0@example.invalid)");
  expect(container.textContent).not.toContain("user3@example.invalid");

  const controls = button.getAttribute("aria-controls") ?? "";
  fireEvent.click(button);
  expect(document.getElementById(controls)?.textContent).toBe("Alex Kim (user3@example.invalid)");
});

it("one guest per name shows the plain list with no hidden spans", () => {
  render(
    <TextProvider locale="en" messages={messages} timeZone="Europe/Zurich">
      <InvitationGuests
        invitees={[
          guest("Alex Kim", "user0@example.invalid"),
          guest("Jo", "user1@example.invalid"),
          guest("Lee", "user2@example.invalid"),
        ]}
      />
    </TextProvider>,
  );
  expect(document.querySelector("span.oh-vh")).toBeNull();
  expect(document.body.textContent).toBe("Alex Kim, Jo, Lee");
});
