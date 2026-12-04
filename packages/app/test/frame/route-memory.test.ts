/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRouteMemory } from "../../src/frame/route-memory.js";
import type { Route } from "../../src/frame/contract.js";

const route = (place: Route["place"], open: string | null = null): Route => ({
  place,
  sub: null,
  open,
  stage: null,
  words: {},
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe("route memory", () => {
  it("keeps the last mail letter when Calendar is reloaded", () => {
    const mail = route("ohbox", "letter-1");
    const calendar = route("week");
    const first = renderHook(({ current }) => useRouteMemory(current, route("ohbox")), {
      initialProps: { current: mail },
    });
    first.rerender({ current: calendar });
    first.unmount();

    const reloaded = renderHook(() => useRouteMemory(calendar, route("ohbox")));
    expect(reloaded.result.current.current.lastMail).toMatchObject(mail);
  });

  it("keeps rendering when session storage refuses a route", () => {
    vi.spyOn(sessionStorage, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    expect(() => renderHook(() => useRouteMemory(route("ohbox", "letter-2"), route("ohbox")))).not.toThrow();
  });
});
