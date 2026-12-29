/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenerJunk, ScreenerJunkBody, ScreenerJunkItem } from "../../src/screener/ports.js";

vi.mock("../../src/screener/list/Junk.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/screener/list/Junk.js")>()),
  junkWho: () => "Booking office",
  useJunkStamp: () => () => ({ when: "09:00", short: "09:00" }),
}));

vi.mock("../../src/text/index.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/text/index.js")>();
  return { ...real, useText: () => Object.assign((key: string) => key, { rich: () => null }) };
});

import { JunkLetter } from "../../src/screener/held/JunkLetter.js";

const booking = `Train to Basel\nDeparture 09:20\nPlatform 4`;

const item: ScreenerJunkItem = {
  mailboxId: "mb-1",
  uid: 1,
  uidValidity: "7",
  subject: "A booking",
  from: { name: "Booking office", address: "booking@rail.example" },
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

describe("a junk booking keeps its lines", () => {
  it("the ready body keeps its line feeds", () => {
    const { container } = render(
      <JunkLetter junk={junkWith({ phase: "ready", text: booking })} item={item} />,
    );
    const bodies = container.querySelectorAll("article .oh-message-body");
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.textContent).toBe(booking);
  });

  it("while it loads no plain body stands", () => {
    const { container } = render(
      <JunkLetter junk={junkWith({ phase: "loading", attempt: 1 })} item={item} />,
    );
    expect(container.querySelector("article .oh-message-body")).toBeNull();
    expect(container.textContent).toContain("junkBodyLoading");
  });
});
