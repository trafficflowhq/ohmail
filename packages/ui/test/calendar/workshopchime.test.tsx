/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TodayList } from "@ohmail/ui/calendar";

afterEach(cleanup);

const TAG = { text: "To answer", hot: true };
const FIRST = {
  id: "first",
  mark: { kind: "outlined" as const },
  time: "Now",
  title: "Workshop",
  now: true,
  startDescription: "From 09:00",
  tag: TAG,
};
const SECOND = { ...FIRST, id: "second", startDescription: "From 09:30" };

describe("coming up during an ongoing meeting", () => {
  it("tells the two meetings apart by when each started", () => {
    render(<TodayList kind="coming" label="Meetings" rows={[FIRST, SECOND]} />);
    const rows = screen.getAllByRole("button", { name: "Workshop Now To answer" });
    expect(rows).toHaveLength(2);
    expect(rows[0].getAttribute("aria-description")).toBe("From 09:00");
    expect(rows[1].getAttribute("aria-description")).toBe("From 09:30");
  });

  it("drops the start words again when a row has no start", () => {
    const { rerender } = render(<TodayList kind="coming" label="Meetings" rows={[FIRST, SECOND]} />);
    rerender(
      <TodayList kind="coming" label="Meetings" rows={[{ ...FIRST, startDescription: undefined }, SECOND]} />,
    );
    const rows = screen.getAllByRole("button", { name: "Workshop Now To answer" });
    expect(rows).toHaveLength(2);
    expect(rows[0].getAttribute("aria-description")).toBeNull();
    expect(rows[0].getAttribute("aria-describedby")).toBeNull();
    expect(rows[1].getAttribute("aria-description")).toBe("From 09:30");
  });
});
