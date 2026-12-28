/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useOpenEventPlacement } from "../../src/calendar/event-card-details.js";

const meeting = { id: "meeting" } as Parameters<typeof useOpenEventPlacement>[0];

function Row() {
  return (
    <div className="oh-erow" data-stop="" aria-current="true" role="button" tabIndex={0}>
      Meeting
    </div>
  );
}

function Card() {
  const { card } = useOpenEventPlacement(meeting, true, false, undefined, () => {});
  return (
    <div ref={card}>
      <button type="button">Close</button>
    </div>
  );
}

function Harness({ open, withRow }: { open: boolean; withRow: boolean }) {
  return (
    <section className="cal-body" tabIndex={-1}>
      {withRow ? <Row /> : null}
      {open ? <Card /> : null}
    </section>
  );
}

function standing(): string {
  const now = document.activeElement;
  return now instanceof HTMLElement && now.textContent ? now.textContent : "nothing";
}

afterEach(cleanup);

describe("focus when the row that opened a meeting is gone", () => {
  it("lets the calendar body take focus when the row went with the card", async () => {
    const view = render(<Harness open={false} withRow />);
    view.getByText("Meeting").focus();
    view.rerender(<Harness open withRow />);
    expect(standing()).toBe("Close");
    view.rerender(<Harness open={false} withRow={false} />);
    await Promise.resolve();
    expect(document.activeElement).toBe(document.querySelector(".cal-body"));
  });

  it("keeps the row taking focus when the card closes and the row stays", async () => {
    const view = render(<Harness open={false} withRow />);
    view.getByText("Meeting").focus();
    view.rerender(<Harness open withRow />);
    expect(standing()).toBe("Close");
    view.rerender(<Harness open={false} withRow />);
    await Promise.resolve();
    expect(standing()).toBe("Meeting");
  });
});
