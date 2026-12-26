/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenerJunk, ScreenerJunkBody, ScreenerJunkItem } from "../../src/screener/ports.js";

vi.mock("../../src/screener/list/Junk.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/screener/list/Junk.js")>()),
  junkWho: () => "Studio",
  useJunkStamp: () => () => ({ when: "09:00", short: "09:00" }),
}));

vi.mock("../../src/text/index.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/text/index.js")>();
  return { ...real, useText: () => Object.assign((key: string) => key, { rich: () => null }) };
});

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

function junkWith(body: ScreenerJunkBody): ScreenerJunk {
  return {
    supported: true,
    phase: "ready",
    items: [item],
    visible: [item],
    mailboxes: [],
    nextCursor: null,
    olderLoading: false,
    reload: () => {},
    loadOlder: () => {},
    bodyFor: () => body,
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
}

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(cleanup);

describe("the loading sentence of a junk letter can be read while it loads", () => {
  it("the loading status is not marked busy", () => {
    const { container } = render(
      <JunkLetter junk={junkWith({ phase: "loading", attempt: 1 })} item={item} />,
    );
    const said = container.querySelectorAll('[role="status"]');
    expect(said).toHaveLength(1);
    expect(said[0]?.textContent).toContain("junkBodyLoading");
    expect(said[0]?.closest('[aria-busy="true"]')).toBeNull();
  });

  it("a ready body says its text with no loading sentence left", () => {
    const { container, rerender } = render(
      <JunkLetter junk={junkWith({ phase: "loading", attempt: 1 })} item={item} />,
    );
    rerender(<JunkLetter junk={junkWith({ phase: "ready", text: "Letter" })} item={item} />);
    expect(container.textContent).toContain("Letter");
    expect(container.textContent).not.toContain("junkBodyLoading");
    const status = container.querySelector('[role="status"]');
    expect(status === null || !status.textContent?.includes("Letter")).toBe(true);
  });
});
