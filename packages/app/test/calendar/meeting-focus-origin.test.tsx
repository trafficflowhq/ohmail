/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useOpenEventPlacement } from "../../src/calendar/event-card-details.js";

const meeting = { id: "meeting" } as Parameters<typeof useOpenEventPlacement>[0];

function Card() {
  const { card } = useOpenEventPlacement(meeting, true, false, undefined, () => {});
  return (
    <div ref={card}>
      <button type="button">Close</button>
    </div>
  );
}

function Harness({
  open,
  withOpener,
  openerDisabled,
}: {
  open: boolean;
  withOpener: boolean;
  openerDisabled: boolean;
}) {
  return (
    <section className="cal-body" tabIndex={-1}>
      {withOpener ? (
        <button type="button" disabled={openerDisabled}>
          Open
        </button>
      ) : null}
      {open ? <Card /> : null}
    </section>
  );
}

function standing(): string {
  const now = document.activeElement;
  return now instanceof HTMLElement && now.textContent ? now.textContent : "nothing";
}

afterEach(cleanup);

describe("focus when the meeting card closes", () => {
  it("lets the calendar body take focus when nothing else stands ready", async () => {
    const view = render(<Harness open={false} withOpener={false} openerDisabled={false} />);
    view.rerender(<Harness open withOpener={false} openerDisabled={false} />);
    expect(standing()).toBe("Close");
    view.rerender(<Harness open={false} withOpener={false} openerDisabled={false} />);
    await Promise.resolve();
    expect(document.activeElement).toBe(document.querySelector(".cal-body"));
  });

  it("lets the calendar body take focus when the opener went disabled", async () => {
    const view = render(<Harness open={false} withOpener openerDisabled={false} />);
    view.getByText("Open").focus();
    view.rerender(<Harness open withOpener openerDisabled />);
    expect(standing()).toBe("Close");
    view.rerender(<Harness open={false} withOpener openerDisabled />);
    await Promise.resolve();
    expect(document.activeElement).toBe(document.querySelector(".cal-body"));
  });

  it("keeps the enabled opener taking focus when the card closes", async () => {
    const view = render(<Harness open={false} withOpener openerDisabled={false} />);
    view.getByText("Open").focus();
    view.rerender(<Harness open withOpener openerDisabled={false} />);
    expect(standing()).toBe("Close");
    view.rerender(<Harness open={false} withOpener openerDisabled={false} />);
    await Promise.resolve();
    expect(standing()).toBe("Open");
  });
});
