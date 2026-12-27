/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { InvitationCard } from "@ohmail/ui/calendar";

afterEach(cleanup);

describe("two invitations with the same show button", () => {
  it("tells them apart by the time the button opens", () => {
    const first = vi.fn();
    const second = vi.fn();
    render(
      <>
        <InvitationCard
          kind="Invitation"
          title="Clinic"
          when="10:00"
          was="09:00"
          show={{ label: "Show in calendar", onPress: first }}
        />
        <InvitationCard
          kind="Invitation"
          title="Clinic"
          when="14:00"
          show={{ label: "Show in calendar", onPress: second }}
        />
      </>,
    );
    expect(
      screen.getByRole("button", { name: "Show in calendar", description: "Clinic 10:00" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Show in calendar", description: "Clinic 14:00" }),
    ).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: "Show in calendar" });
    fireEvent.click(buttons[1]!);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it("keeps the compact card without the show button", () => {
    const show = vi.fn();
    const { rerender } = render(
      <InvitationCard
        kind="Invitation"
        title="Clinic"
        when="10:00"
        show={{ label: "Show in calendar", onPress: show }}
      />,
    );
    rerender(
      <InvitationCard
        kind="Invitation"
        title="Clinic"
        when="10:00"
        compact
        show={{ label: "Show in calendar", onPress: show }}
      />,
    );
    const group = screen.getByRole("group", { name: "Invitation" });
    expect(within(group).queryByRole("button", { name: "Show in calendar" })).toBeNull();
  });
});
