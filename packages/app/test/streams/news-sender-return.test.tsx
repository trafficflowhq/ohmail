/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { useState, type ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { Message } from "@ohmail/ui/mail";
import { StreamItem } from "../../src/stream/StreamItem.js";

vi.mock("../../src/stream/ReceiptEvents.js", () => ({
  useReceiptEventRows: () => null,
}));

type Clip = ComponentProps<typeof Message>["clip"];

function OpenCard({ clip }: { clip?: Clip }) {
  return (
    <>
      <Message head={<button className="oh-messagehead-sender">South</button>}>Second</Message>
      <div data-conv-id="a">
        <Message clip={clip} head={<button className="oh-messagehead-sender">North</button>}>
          Tea
        </Message>
      </div>
    </>
  );
}

function fixture(onCollapse?: () => void) {
  const open = vi.fn();
  const closeAddress = vi.fn(onCollapse);
  function Shell() {
    const [whole, setWhole] = useState(true);
    const props = {
      m: {
        id: "a",
        subject: "Train",
        date: "2026-12-01T12:00:00Z",
        from: { name: "North", address: "" },
        unread: false,
      } as unknown as EngineMessage,
      reader: { PreviewHead: () => null, OpenCard },
      t: (key: string) => key,
      locale: "en",
      now: new Date(0),
      text: null,
      conversation: {},
      place: "news",
      bodyState: "ready",
      phone: false,
      whole,
      addressed: false,
      linked: false,
      opened: false,
      active: false,
      marked: false,
      preview: false,
      markUnread: () => {},
      scroller: undefined,
      open,
      closeAddress,
      enter: () => {},
      hydrateOpened: () => {},
      setWhole: (_id: string, next: boolean) => setWhole(next),
    } as unknown as ComponentProps<typeof StreamItem>;
    return <StreamItem {...props} />;
  }
  return { Shell, open, closeAddress };
}

afterEach(cleanup);

it("keeps the keys on the same sender when the conversation stays on screen", () => {
  const { Shell, open, closeAddress } = fixture();
  const { container } = render(<Shell />);
  const collapse = within(container).getByRole("button", { name: "item.collapse" });
  collapse.focus();
  open.mockClear();
  fireEvent.click(collapse);
  expect(document.activeElement).toBe(within(container).getByRole("button", { name: "North" }));
  expect(open).not.toHaveBeenCalled();
  expect(closeAddress).toHaveBeenCalledTimes(1);
  expect(container.querySelector("[data-stream-item]")!.hasAttribute("tabindex")).toBe(false);
});

it("leaves the keys where the reader moved them during the collapse", () => {
  const south = () => within(document.body).getByRole("button", { name: "South" });
  const { Shell, closeAddress } = fixture(() => south().focus());
  const { container } = render(<Shell />);
  const collapse = within(container).getByRole("button", { name: "item.collapse" });
  collapse.focus();
  fireEvent.click(collapse);
  expect(document.activeElement).toBe(south());
  expect(closeAddress).toHaveBeenCalledTimes(1);
});
