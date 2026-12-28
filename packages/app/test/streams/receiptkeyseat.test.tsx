/** @vitest-environment jsdom */
import { act, cleanup, render, within } from "@testing-library/react";
import type { ComponentProps, ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { FoundEventRow } from "@ohmail/ui/calendar";
import { StreamItem } from "../../src/stream/StreamItem.js";

const offers = vi.hoisted(() => ({ rows: null as ReactElement[] | null }));
vi.mock("../../src/stream/ReceiptEvents.js", () => ({
  useReceiptEventRows: () => offers.rows,
}));

let open: ReturnType<typeof vi.fn>;

function offerRow(title: string): ReactElement {
  return (
    <FoundEventRow
      key={`offer-${title}`}
      when="Noon"
      title={title}
      dismiss={{ label: `Dismiss ${title}`, onPress: () => {} }}
    />
  );
}

function PreviewHead() {
  return (
    <button type="button" className="oh-messagehead-sender">
      North
    </button>
  );
}

function Shell() {
  const props = {
    m: {
      id: "a",
      subject: "Train",
      date: "2026-12-01T12:00:00Z",
      from: { name: "North", address: "" },
      unread: false,
    } as unknown as EngineMessage,
    reader: { PreviewHead },
    t: (key: string) => key,
    locale: "en",
    now: new Date(0),
    text: "Ticket",
    place: "receipts",
    bodyState: "ready",
    phone: false,
    whole: false,
    open,
    hydrateOpened: () => {},
  } as unknown as ComponentProps<typeof StreamItem>;
  return <StreamItem {...props} />;
}

afterEach(() => {
  cleanup();
  offers.rows = null;
  vi.restoreAllMocks();
});

it("moves the seat to the next offer, then to the sender, as offers vanish", () => {
  open = vi.fn();
  offers.rows = [offerRow("A"), offerRow("B")];
  const { container, rerender } = render(<Shell />);
  const first = within(container).getByRole("button", { name: "Dismiss A" });
  act(() => {
    first.focus();
  });
  offers.rows = [offerRow("B")];
  rerender(<Shell />);
  expect(document.activeElement).toBe(within(container).getByRole("button", { name: "Dismiss B" }));
  offers.rows = null;
  rerender(<Shell />);
  expect(document.activeElement).toBe(within(container).getByRole("button", { name: "North" }));
  expect(open).not.toHaveBeenCalled();
});

it("keeps focus outside the card when it already left the seat", () => {
  open = vi.fn();
  offers.rows = [offerRow("A"), offerRow("B")];
  const outside = document.createElement("button");
  outside.textContent = "Attach";
  document.body.append(outside);
  const { container, rerender } = render(<Shell />);
  act(() => {
    within(container).getByRole("button", { name: "Dismiss A" }).focus();
  });
  act(() => {
    outside.focus();
  });
  offers.rows = [offerRow("B")];
  rerender(<Shell />);
  expect(document.activeElement).toBe(outside);
  outside.remove();
});
