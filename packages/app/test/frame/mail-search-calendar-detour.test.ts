/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useRouteMemory } from "../../src/frame/route-memory.js";
import type { Route } from "../../src/frame/contract.js";

const route = (place: Route["place"], words: Route["words"] = {}, open: string | null = null): Route => ({
  place,
  sub: null,
  open,
  stage: null,
  words,
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe("route memory keeps the mail search return through a calendar detour", () => {
  it("keeps the full search return through the week and calendar search detour", () => {
    const history = route("history", {}, "letter-1");
    const search = route("search", { q: "fern" });
    const week = route("week");
    const calSearch = route("calsearch");

    const hook = renderHook(({ current }) => useRouteMemory(current, route("ohbox")), {
      initialProps: { current: history },
    });
    hook.rerender({ current: search });
    hook.rerender({ current: week });
    expect(hook.result.current.current.lastCalendar).toEqual(week);
    hook.rerender({ current: calSearch });
    expect(hook.result.current.current.lastCalendar).toEqual(calSearch);

    hook.rerender({ current: search });
    expect(hook.result.current.current.lastMail).toEqual(search);
    expect(hook.result.current.current.searchFrom).toEqual(history);
  });

  it("keeps the week as the return place when no mail search ran before the detour", () => {
    const history = route("history", {}, "letter-1");
    const week = route("week");

    const hook = renderHook(({ current }) => useRouteMemory(current, route("ohbox")), {
      initialProps: { current: history },
    });
    hook.rerender({ current: week });

    expect(hook.result.current.current.searchFrom).toEqual(week);
  });
});
