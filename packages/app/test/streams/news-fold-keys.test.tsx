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
    <Message head={null} clip={clip}>
      Tea
    </Message>
  );
}

function fixture() {
  const open = vi.fn();
  const closeAddress = vi.fn();
  function Shell() {
    const [whole, setWhole] = useState(false);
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

it("hands the keyboard to the new fold control on expand and on collapse", () => {
  const { Shell, open, closeAddress } = fixture();
  render(<Shell />);
  const expand = within(document.body).getByRole("button", { name: "item.expand" });
  expand.focus();
  fireEvent.click(expand);
  expect(document.activeElement).toBe(within(document.body).getByRole("button", { name: "item.collapse" }));
  expect(open).toHaveBeenCalledTimes(1);
  const collapse = within(document.body).getByRole("button", { name: "item.collapse" });
  collapse.focus();
  fireEvent.click(collapse);
  expect(document.activeElement).toBe(within(document.body).getByRole("button", { name: "item.expand" }));
  expect(closeAddress).toHaveBeenCalledTimes(1);
});

it("leaves the keys where the reader put them when the press was not on the control", () => {
  const { Shell } = fixture();
  const { container } = render(<Shell />);
  const sibling = document.createElement("button");
  document.body.append(sibling);
  try {
    sibling.focus();
    fireEvent.click(within(container).getByRole("button", { name: "item.expand" }));
    expect(document.activeElement).toBe(sibling);
  } finally {
    sibling.remove();
  }
});
