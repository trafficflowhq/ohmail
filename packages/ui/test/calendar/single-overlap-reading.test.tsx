/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { InvitationCard } from "@ohmail/ui/calendar";

afterEach(cleanup);

describe("a compact card reads one overlap once", () => {
  it("names the group by its description and hides the tag that says the same", () => {
    render(
      <InvitationCard
        kind="Invitation"
        title="Clay"
        when="10:00"
        compact
        around={[{ tag: "overlaps", text: "10:15 Pottery" }]}
      />,
    );
    const group = screen.getByRole("group", { name: "Invitation" });
    expect(group.getAttribute("aria-description")).toBe("overlaps 10:15 Pottery");
    const tag = screen.getByText("overlaps");
    expect(tag.getAttribute("aria-hidden")).toBe("true");
    expect(tag.getAttribute("title")).toBe("10:15 Pottery");
    const described = group.getAttribute("aria-describedby");
    expect(described).not.toBeNull();
    const target = described ? document.getElementById(described) : null;
    expect(target).not.toBeNull();
    expect(target?.textContent).toBe("overlaps 10:15 Pottery");
  });

  it("keeps both silent when the first around entry carries no text", () => {
    const { rerender } = render(
      <InvitationCard
        kind="Invitation"
        title="Clay"
        when="10:00"
        compact
        around={[{ tag: "overlaps", text: "10:15 Pottery" }]}
      />,
    );
    rerender(
      <InvitationCard
        kind="Invitation"
        title="Clay"
        when="10:00"
        compact
        around={[{ tag: "overlaps", text: "" }]}
      />,
    );
    const group = screen.getByRole("group", { name: "Invitation" });
    expect(group.getAttribute("aria-description")).toBeNull();
    expect(group.getAttribute("aria-describedby")).toBeNull();
    expect(screen.getByText("overlaps").getAttribute("aria-hidden")).toBeNull();
  });
});
