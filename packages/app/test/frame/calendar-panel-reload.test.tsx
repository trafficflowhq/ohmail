/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FrameHost, WindowFacts } from "../../src/frame/contract.js";
import { useFrameAddress } from "../../src/frame/frame-address.js";

// Reloading a local calendar search must leave the side panel open, not only the search words.
function hostFor(fragment: string) {
  const write = vi.fn();
  const host = {
    capabilities: { products: "both" },
    features: {
      calendar: { places: { calsearch: {} } },
      places: { ohbox: "none" },
    },
    device: { address: { subscribe: () => () => undefined, read: () => fragment, write } },
  };
  return { host: host as unknown as FrameHost, write };
}

function open(fragment: string) {
  const { host, write } = hostFor(fragment);
  const { result } = renderHook(() => useFrameAddress(host, {} as WindowFacts, null));
  return { words: result.current.route.words, write };
}

afterEach(cleanup);

describe("the side panel when a local calendar search reloads", () => {
  it("keeps the agenda panel on a reloaded local search", () => {
    const { words, write } = open("#/cal/find/2026-12-27?panel=agenda&local=lost");
    expect(words).toEqual({ panel: "agenda", local: "lost", q: "" });
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps the invitations panel on a reloaded local search", () => {
    const { words, write } = open("#/cal/find/2026-12-27?panel=invitations&local=lost");
    expect(words).toEqual({ panel: "invitations", local: "lost", q: "" });
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps the slot a new event was opened on", () => {
    const { words } = open("#/cal/find/2026-12-27?panel=new&draftDay=2026-12-29&slot=540-600&local=lost");
    expect(words).toEqual({ panel: "new", draftDay: "2026-12-29", slot: "540-600", local: "lost", q: "" });
  });

  it("leaves a search that names no panel alone", () => {
    const { words, write } = open("#/cal/find/2026-12-27?local=lost");
    expect(words).toEqual({ local: "lost", q: "" });
    expect(write).not.toHaveBeenCalled();
  });
});
