/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi, type ComponentProps } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { StreamItem } from "../../src/stream/StreamItem.js";

const PROBE = "R&amp;D &#8212; 10 &lt; 12";

vi.mock("../../src/stream/use-stream-item.js", () => ({
  useStreamItem: () => ({ card: null, receiptEvents: null }),
}));

vi.mock("../../src/reader/BodyLoadStatus.js", () => ({
  BodyLoadStatus: () => null,
}));

function PreviewHead() {
  return null;
}

function fixture(
  place: "news" | "receipts",
  text: string | null,
  bodyState: ComponentProps<typeof StreamItem>["bodyState"],
) {
  const m = {
    id: "a",
    subject: "",
    date: null,
    snippet: PROBE,
    from: { name: "North", address: "" },
    unread: false,
  } as unknown as EngineMessage;
  return {
    m,
    reader: { PreviewHead },
    t: (key: string) => key,
    locale: "en",
    now: new Date(0),
    text,
    place,
    bodyState,
    phone: false,
    whole: false,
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

it("reads a folded receipt's snippet through the reader's decoder", () => {
  const { container } = render(<StreamItem {...fixture("receipts", null, undefined)} />);
  expect(container.textContent).toContain("R&D — 10 < 12");
});

it("decodes a news letter's snippet while its body loads or fails", () => {
  const loading = render(<StreamItem {...fixture("news", null, "loading")} />);
  expect(loading.container.textContent).toContain("R&D — 10 < 12");
  cleanup();
  const failed = render(<StreamItem {...fixture("news", null, "failed")} />);
  expect(failed.container.textContent).toContain("R&D — 10 < 12");
});

it("keeps an arrived body's words exactly as they arrive", () => {
  const { container } = render(<StreamItem {...fixture("news", "Show &amp;", "full")} />);
  expect(container.textContent).toContain("Show &amp;");
});
