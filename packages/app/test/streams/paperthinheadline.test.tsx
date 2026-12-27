/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi, type ComponentProps } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { StreamItem } from "../../src/stream/StreamItem.js";

vi.mock("../../src/stream/use-stream-item.js", () => ({
  useStreamItem: () => ({ card: null }),
}));

function OpenCard() {
  return <h2>opened card</h2>;
}

function fixture(subject: string, place: "news" | "receipts") {
  const m = {
    id: "a",
    subject,
    from: { name: "North", address: "" },
    unread: false,
  } as unknown as EngineMessage;
  return {
    m,
    reader: { OpenCard },
    t: (key: string) => key,
    locale: "en",
    now: new Date(0),
    text: "the words",
    place,
    bodyState: "ready",
    phone: false,
    whole: true,
    conversation: undefined,
    addressed: false,
    linked: false,
    opened: false,
    active: false,
    marked: false,
    preview: false,
    markUnread: () => {},
    scroller: undefined,
    open: () => {},
    closeAddress: () => {},
    enter: () => {},
    hydrateOpened: () => {},
    setWhole: () => {},
  } as unknown as ComponentProps<typeof StreamItem>;
}

afterEach(cleanup);

it("names the open news group by its sender when the subject is only invisible filler", () => {
  const { getByRole } = render(<StreamItem {...fixture("\u200b\u034f", "news")} />);
  const group = getByRole("group");
  expect(group.getAttribute("aria-label")).toBe("North");
  expect(group.tabIndex).toBe(0);
});

it("names the open receipts group by its sender when the subject is a lone soft hyphen", () => {
  const { getByRole } = render(<StreamItem {...fixture(" \u00ad ", "receipts")} />);
  const group = getByRole("group");
  expect(group.getAttribute("aria-label")).toBe("North");
  expect(group.tabIndex).toBe(0);
});

it("keeps a padded real subject as the open group's name", () => {
  const { getByRole, rerender } = render(<StreamItem {...fixture("\u200b\u034f", "news")} />);
  expect(getByRole("group").getAttribute("aria-label")).toBe("North");
  rerender(<StreamItem {...fixture("  Train  ", "news")} />);
  expect(getByRole("group").getAttribute("aria-label")).toBe("Train");
});
