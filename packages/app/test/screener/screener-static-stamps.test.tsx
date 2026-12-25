/** @vitest-environment jsdom */
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenerJunk, ScreenerJunkItem } from "../../src/screener/ports.js";

vi.mock("../../src/screener/list/Junk.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/screener/list/Junk.js")>()),
  junkWho: () => "Studio",
  useJunkStamp: () => () => ({ when: "09:00", short: "09:00" }),
}));

vi.mock("../../src/text/index.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/text/index.js")>();
  return { ...real, useText: () => Object.assign((key: string) => key, { rich: () => null }) };
});

import { HeldLetter } from "../../src/screener/held/HeldLetter.js";
import { JunkLetter } from "../../src/screener/held/JunkLetter.js";

const item: ScreenerJunkItem = {
  mailboxId: "mb-1",
  uid: 1,
  uidValidity: "7",
  subject: "An offer",
  from: { name: "Studio", address: "studio@shop.example" },
  date: "2026-11-10T09:00:00Z",
  messageIdHeader: null,
  seen: false,
  origin: "provider",
};

const junk: ScreenerJunk = {
  supported: true,
  phase: "ready",
  items: [item],
  visible: [item],
  mailboxes: [],
  nextCursor: null,
  olderLoading: false,
  reload: () => {},
  loadOlder: () => {},
  bodyFor: () => ({ phase: "ready", text: "the body of the letter" }),
  openBody: () => {},
  rescue: () => {},
  rescuing: () => false,
  dismissRescue: () => {},
  search: {
    query: "",
    setQuery: () => {},
    phase: "idle",
    hits: [],
    localCount: 0,
    mailboxes: [],
    truncated: false,
    searchServer: () => {},
  },
};

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(cleanup);

describe("the screener heads draw their sender and time as text", () => {
  it("an open junk letter shows who and when with no dead buttons", () => {
    const { container } = render(<JunkLetter junk={junk} item={item} />);
    const head = container.querySelector(".oh-messagehead");
    expect(head?.textContent).toContain("Studio");
    expect(head?.textContent).toContain("09:00");
    expect(head?.querySelectorAll("button")).toHaveLength(0);
  });

  it("a held head keeps only its sender button and prints the time", () => {
    const onPerson = vi.fn();
    const onRetry = vi.fn();
    const props: ComponentProps<typeof HeldLetter> = {
      letter: { id: "h", subject: "Note", time: "09:00" },
      from: { name: "Studio", address: "studio@shop.example" },
      checked: null,
      segment: "waiting",
      invites: false,
      onPerson,
      onRetry,
    };
    const { container } = render(<HeldLetter {...props} showBody={false} />);
    const head = container.querySelector(".oh-messagehead");
    expect(head?.textContent).toContain("09:00");
    const buttons = head?.querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    const sender = buttons?.[0];
    expect(sender?.textContent).toContain("Studio");
    fireEvent.click(sender!);
    expect(onPerson).toHaveBeenCalledTimes(1);
    expect(onPerson.mock.calls[0]?.[0]).toBe(sender);
  });
});
