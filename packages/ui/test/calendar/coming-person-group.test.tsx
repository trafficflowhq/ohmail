/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TodayList } from "@ohmail/ui/calendar";

afterEach(cleanup);

describe("the upcoming list on a contact card", () => {
  it("names its group with the personal label and the count, while the heading stays as printed", () => {
    const { rerender } = render(
      <TodayList
        kind="coming"
        label="Coming up with Petra"
        heading={{ title: "Coming up" }}
        rows={[]}
        more="+2"
      />,
    );
    expect(screen.getByRole("group", { name: "Coming up with Petra +2" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Coming up +2" })).toBeTruthy();
    rerender(
      <TodayList kind="coming" label="Coming up with Sam" heading={{ title: "Coming up" }} rows={[]} />,
    );
    expect(screen.getByRole("group", { name: "Coming up with Sam" })).toBeTruthy();
  });

  it("leaves the today list named by its heading, date and all", () => {
    render(
      <TodayList kind="today" label="Today" heading={{ title: "Today", date: "Tue 10 Nov" }} rows={[]} />,
    );
    expect(screen.getByRole("group", { name: /Today/ })).toBeTruthy();
    expect(screen.getByRole("group", { name: /Tue 10 Nov/ })).toBeTruthy();
  });
});
