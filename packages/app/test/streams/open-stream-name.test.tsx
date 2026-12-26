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

function fixture(whole: boolean, subject: string, conversation?: unknown) {
  const m = {
    id: "a",
    subject,
    from: { name: "North", address: "" },
    unread: false,
  } as unknown as EngineMessage;
  const props = {
    m,
    reader: { OpenCard },
    t: (key: string) => key,
    locale: "en",
    now: new Date(0),
    text: "the words",
    place: "news",
    bodyState: "ready",
    phone: false,
    whole,
    conversation,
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
  return props;
}

afterEach(cleanup);

it("names the focusable open wrapper by its subject, else by its sender", () => {
  const { container, rerender } = render(<StreamItem {...fixture(true, "Train")} />);
  const item = container.querySelector("[data-stream-item]")!;
  expect(item.getAttribute("role")).toBe("group");
  expect(item.getAttribute("aria-label")).toBe("Train");
  expect(item.getAttribute("tabindex")).toBe("0");
  rerender(<StreamItem {...fixture(true, "   ")} />);
  expect(container.querySelector("[data-stream-item]")!.getAttribute("aria-label")).toBe("North");
});

it("leaves a folded wrapper without a role, name or tab stop", () => {
  const { container } = render(<StreamItem {...fixture(false, "Train", {})} />);
  const item = container.querySelector("[data-stream-item]")!;
  expect(item.getAttribute("role")).toBeNull();
  expect(item.getAttribute("aria-label")).toBeNull();
  expect(item.getAttribute("tabindex")).toBeNull();
});
