/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { InvitationGuests } from "../../src/reader/InvitationGuests.js";
import { TextProvider } from "../../src/text/index.js";
import messages from "../../messages/reader-invitation.en.json" with { type: "json" };

afterEach(cleanup);

function guest(name: string) {
  return { name, address: "", role: "required" as const, answer: "none" as const };
}
const FOUR = [guest("North"), guest("East"), guest("South"), guest("West")];

function shell(invitees: Parameters<typeof InvitationGuests>[0]["invitees"], extra?: React.ReactNode) {
  return (
    <TextProvider locale="en" messages={messages} timeZone="Europe/Zurich">
      <InvitationGuests invitees={invitees} />
      {extra}
    </TextProvider>
  );
}

it("a shrink with focus on the guest button leaves the place on the guest names", () => {
  const view = render(shell(FOUR));
  (screen.getByRole("button") as HTMLElement).focus();
  view.rerender(shell(FOUR.slice(0, 3)));
  expect(screen.queryByRole("button")).toBeNull();
  const landed = document.activeElement as HTMLElement;
  expect(landed.tagName).toBe("SPAN");
  expect(landed.tabIndex).toBe(-1);
  expect(landed.textContent).toBe("North, East, South");
});

it("a shrink leaves an outside focus alone", () => {
  const view = render(shell(FOUR, <button type="button">elsewhere</button>));
  const outside = screen.getByRole("button", { name: "elsewhere" }) as HTMLElement;
  outside.focus();
  view.rerender(shell(FOUR.slice(0, 3), <button type="button">elsewhere</button>));
  expect(document.activeElement).toBe(outside);
});
