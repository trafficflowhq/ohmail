/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { InvitationCard } from "@ohmail/ui/calendar";

afterEach(cleanup);

describe("the compact invitation card hears which appointment overlaps", () => {
  it("describes the first thing around it on the group, and the tag keeps its own title", () => {
    render(
      <InvitationCard
        kind="Invitation"
        title="Clay"
        when="10:00"
        compact
        around={[
          { tag: "overlaps", text: "10:15 Pottery" },
          { tag: "overlaps", text: "10:20 Lunch" },
        ]}
      />,
    );
    const group = screen.getByRole("group", { name: "Invitation" });
    expect(group.getAttribute("aria-description")).toBe("overlaps 10:15 Pottery");
    const tag = screen.getByText("overlaps");
    expect(tag.getAttribute("title")).toBe("10:15 Pottery");
  });

  it("says nothing about a conflict when nothing stands around it", () => {
    const { rerender } = render(
      <InvitationCard
        kind="Invitation"
        title="Clay"
        when="10:00"
        compact
        around={[{ tag: "overlaps", text: "10:15 Pottery" }]}
      />,
    );
    expect(screen.getByRole("group", { name: "Invitation" }).getAttribute("aria-description")).toBe(
      "overlaps 10:15 Pottery",
    );
    rerender(<InvitationCard kind="Invitation" title="Clay" when="10:00" compact />);
    expect(screen.getByRole("group", { name: "Invitation" }).getAttribute("aria-description")).toBeNull();
  });

  it("stays silent when the first around entry carries no text", () => {
    render(
      <InvitationCard
        kind="Invitation"
        title="Clay"
        when="10:00"
        compact
        around={[{ tag: "overlaps", text: "" }]}
      />,
    );
    expect(screen.getByRole("group", { name: "Invitation" }).getAttribute("aria-description")).toBeNull();
  });
});
