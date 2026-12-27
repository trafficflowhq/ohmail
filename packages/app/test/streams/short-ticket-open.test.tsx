/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { StreamItem } from "../../src/stream/StreamItem.js";

vi.mock("../../src/stream/ReceiptEvents.js", () => ({
  useReceiptEventRows: () => null,
}));

function stubHeights() {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(60);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(60);
}

function fixture(phone: boolean, message: Partial<EngineMessage>) {
  const open = vi.fn();
  function Shell() {
    const props = {
      m: {
        id: "a",
        subject: "Train",
        date: "2026-12-01T12:00:00Z",
        from: { name: "North", address: "" },
        unread: false,
        ...message,
      } as unknown as EngineMessage,
      reader: { PreviewHead: () => null },
      t: (key: string) => key,
      locale: "en",
      now: new Date(0),
      text: "Ticket",
      place: "news",
      bodyState: "ready",
      phone,
      whole: false,
      routeHeading: false,
      addressed: false,
      linked: false,
      opened: false,
      active: false,
      marked: false,
      preview: false,
      markUnread: () => {},
      scroller: undefined,
      open,
      closeAddress: vi.fn(),
      enter: () => {},
      hydrateOpened: () => {},
      setWhole: () => {},
    } as unknown as ComponentProps<typeof StreamItem>;
    return <StreamItem {...props} />;
  }
  return { Shell, open };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("offers Read in full on a short phone card carrying a file", () => {
  stubHeights();
  const { Shell, open } = fixture(true, { hasAttachments: true, attachmentCount: 1 });
  render(<Shell />);
  const full = within(document.body).getByRole("button", { name: "item.full" });
  fireEvent.click(full);
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith("a");
});

it("offers Expand on the desktop card carrying a file", () => {
  stubHeights();
  const { Shell } = fixture(false, { hasAttachments: true, attachmentCount: 1 });
  render(<Shell />);
  within(document.body).getByRole("button", { name: "item.expand" });
});

it("keeps the fileless short card whole without a control", () => {
  stubHeights();
  const { Shell } = fixture(true, { hasAttachments: false, attachmentCount: 0 });
  const { container } = render(<Shell />);
  expect(within(container).queryByRole("button", { name: "item.full" })).toBeNull();
});
