/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { EventCard } from "@ohmail/ui/calendar";

afterEach(cleanup);

const close = { label: "Close" };
const rows = [{ label: "Calendar", text: "Work" }];

describe("the saved status announces its change", () => {
  it("the waiting span becomes the confirmation, still one status node", () => {
    const { rerender } = render(
      <EventCard
        title="Poster review"
        tone={153}
        when="14:30"
        close={close}
        status={{ text: "Waiting for Outlook", failed: false, mark: "server" }}
        rows={rows}
      />,
    );
    const before = screen.getByRole("status");
    rerender(
      <EventCard
        title="Poster review"
        tone={153}
        when="14:30"
        close={close}
        status={{ text: "Saved in Outlook", failed: false, confirmed: true }}
        rows={rows}
      />,
    );
    const after = screen.getAllByRole("status");
    expect(after).toHaveLength(1);
    expect(after[0]).toBe(before);
    expect(after[0].textContent).toBe("Saved in Outlook");
    expect(after[0].textContent).not.toContain("Work");
    expect(screen.getByText("Work")).not.toBeNull();
  });

  it("removing the status leaves no live region behind and the card unchanged", () => {
    const { rerender } = render(
      <EventCard
        title="Poster review"
        tone={153}
        when="14:30"
        close={close}
        status={{ text: "Waiting for Outlook", failed: false, mark: "server" }}
        rows={rows}
      />,
    );
    rerender(<EventCard title="Poster review" tone={153} when="14:30" close={close} rows={rows} />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("Work")).not.toBeNull();
    expect(screen.getByRole("dialog", { name: "Poster review" })).not.toBeNull();
  });
});
