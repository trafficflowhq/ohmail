/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useOpenEventPlacement } from "../../src/calendar/event-card-details.js";

const meeting = { id: "meeting" } as Parameters<typeof useOpenEventPlacement>[0];

function Row({ name }: { name: string }) {
  return (
    <div className="oh-erow" data-stop="" aria-current="true" role="button" tabIndex={0}>
      {name}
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

function Harness({ open }: { open: boolean }) {
  return (
    <>
      <Row name="Search" />
      <Row name="Agenda" />
      {open ? <Card /> : null}
    </>
  );
}

/** The row the keyboard stands on right now, by its words. */
function standing(): string {
  const now = document.activeElement;
  return now instanceof HTMLElement && now.textContent ? now.textContent : "nothing";
}

afterEach(cleanup);

describe("the row that opened the meeting", () => {
  it("takes the focus back to the row the keyboard stood on, not the first one", () => {
    const view = render(<Harness open={false} />);
    const agenda = view.getByText("Agenda");
    agenda.focus();
    view.rerender(<Harness open />);
    expect(standing()).toBe("Close");
    view.rerender(<Harness open={false} />);
    expect(standing()).toBe("Agenda");
  });

  it("does the same when the search row opened it", () => {
    const view = render(<Harness open={false} />);
    const search = view.getByText("Search");
    search.focus();
    view.rerender(<Harness open />);
    expect(standing()).toBe("Close");
    view.rerender(<Harness open={false} />);
    expect(standing()).toBe("Search");
  });
});
