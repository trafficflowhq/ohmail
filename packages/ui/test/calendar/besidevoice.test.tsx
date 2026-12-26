/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TodayList } from "@ohmail/ui/calendar";

afterEach(cleanup);

const TAG = { text: "To answer", hot: true };

describe("the answer reminder beside a meeting", () => {
  it("Today's row describes itself with the supplied tag words, and drops it with no tag", () => {
    const { rerender } = render(
      <TodayList
        kind="today"
        label="Today"
        rows={[{ id: "a", mark: { kind: "outlined" }, time: "11", title: "Review", tag: TAG }]}
      />,
    );
    const row = screen.getByRole("button", { name: "11 Review" });
    expect(row.getAttribute("aria-description")).toBe("To answer");
    rerender(
      <TodayList
        kind="today"
        label="Today"
        rows={[{ id: "a", mark: { kind: "outlined" }, time: "11", title: "Review" }]}
      />,
    );
    expect(screen.getByRole("button", { name: "11 Review" }).getAttribute("aria-description")).toBeNull();
  });

  it("Coming up keeps its visible tag in the name and adds no description", () => {
    render(
      <TodayList
        kind="coming"
        label="Coming up"
        rows={[{ id: "a", mark: { kind: "outlined" }, time: "11", title: "Review", tag: TAG }]}
      />,
    );
    const row = screen.getByRole("button", { name: "Review 11 To answer" });
    expect(row.getAttribute("aria-description")).toBeNull();
  });
});
