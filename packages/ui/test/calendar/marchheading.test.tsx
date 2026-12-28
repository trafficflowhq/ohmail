/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { CalendarHead } from "../../src/calendar/Shell/CalendarHead.js";

afterEach(cleanup);

function narrowStyle() {
  return <style>{`.oh-calhead-full { display: none }`}</style>;
}

describe("the heading keeps its full name when only the short date fits", () => {
  it("names the heading in full beside the hidden long span", () => {
    render(
      <>
        {narrowStyle()}
        <CalendarHead
          title="March 2026"
          shortTitle="Mar"
          hot={false}
          goTo={{ label: "March 2026, go to a date" }}
        />
      </>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "March 2026" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "March 2026, go to a date" })).toBeTruthy();
  });

  it("adds the sub to the heading name", () => {
    const { rerender } = render(
      <>
        {narrowStyle()}
        <CalendarHead title="March 2026" shortTitle="Mar" hot={false} />
      </>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "March 2026" })).toBeTruthy();
    rerender(
      <>
        {narrowStyle()}
        <CalendarHead title="March 2026" shortTitle="Mar" hot={false} sub="Work" />
      </>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "March 2026 Work" })).toBeTruthy();
  });

  it("leaves a plain heading nameless when there is no abbreviation", () => {
    render(<CalendarHead title="Invitations" hot={false} />);
    expect(screen.getByRole("heading", { level: 1, name: "Invitations" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
