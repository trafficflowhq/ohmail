/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useEventCardActions } from "../../src/calendar/use-event-card-actions.js";

vi.mock("../../src/calendar/DraftCalendarMenu.js", () => ({
  CalendarMenuItems: () => null,
}));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ plan: { device: "desktop" } }),
}));
vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
}));

const hide = { id: "hideCalendar", label: "Hide calendar", icon: "x", onPress: () => undefined };

const input = {
  event: { viewOnly: true },
  actions: { busy: false, question: null, proposal: { baseOf: () => undefined } },
  edit: null,
  removable: null,
  destinations: [],
  invited: false,
} as unknown as Parameters<typeof useEventCardActions>[0];

function Harness({ shown }: { shown: boolean }) {
  const result = useEventCardActions({ ...input, ...(shown ? { hide } : {}) });
  return <>{result.panel}</>;
}

afterEach(cleanup);

const moreButton = (view: ReturnType<typeof render>) => view.getByRole("button", { name: "more" });

describe("the more menu closes with the panel it serves", () => {
  it("stays open while the panel stands and closes when the panel goes", () => {
    const view = render(<Harness shown />);
    fireEvent.click(moreButton(view));
    expect(view.getByText("Hide calendar")).toBeTruthy();
    view.rerender(<Harness shown />);
    expect(moreButton(view).getAttribute("aria-expanded")).toBe("true");
    expect(view.getByText("Hide calendar")).toBeTruthy();
  });

  it("does not return open to the new panel after the choice comes back", () => {
    const view = render(<Harness shown />);
    fireEvent.click(moreButton(view));
    view.rerender(<Harness shown={false} />);
    expect(view.queryByRole("button", { name: "more" })).toBeNull();
    view.rerender(<Harness shown />);
    expect(moreButton(view).getAttribute("aria-expanded")).toBe("false");
    expect(view.queryByText("Hide calendar")).toBeNull();
    fireEvent.click(moreButton(view));
    expect(view.getByText("Hide calendar")).toBeTruthy();
  });
});
