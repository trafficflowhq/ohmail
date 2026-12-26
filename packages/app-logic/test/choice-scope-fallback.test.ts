/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { usePersistedChoice } from "../src/storage/persisted-ui.js";

const ALLOWED = ["relevance", "date_desc"] as const;

afterEach(() => {
  cleanup();
  for (const key of ["sort.a", "sort.b", "sort.c"]) window.localStorage.removeItem(key);
});

function openChoice(key: string | null) {
  return renderHook(({ k }: { k: string | null }) => usePersistedChoice(k, ALLOWED, "relevance"), {
    initialProps: { k: key },
  });
}

describe("the saved order belongs to its own key", () => {
  it("a scope with no saved order falls back instead of inheriting the previous scope's", () => {
    window.localStorage.setItem("sort.a", "date_desc");
    window.localStorage.setItem("sort.c", "retired");
    const { result, rerender } = openChoice("sort.a");
    expect(result.current[0]).toBe("date_desc");
    rerender({ k: "sort.b" });
    expect(result.current[0]).toBe("relevance");
    rerender({ k: "sort.c" });
    expect(result.current[0]).toBe("relevance");
    expect(window.localStorage.getItem("sort.c")).toBe("retired");
    rerender({ k: null });
    expect(result.current[0]).toBe("relevance");
  });

  it("revisiting a scope reads its saved order, and a new choice writes back to it", () => {
    window.localStorage.setItem("sort.a", "date_desc");
    const { result, rerender } = openChoice("sort.a");
    expect(result.current[0]).toBe("date_desc");
    rerender({ k: "sort.b" });
    expect(result.current[0]).toBe("relevance");
    rerender({ k: "sort.a" });
    expect(result.current[0]).toBe("date_desc");
    act(() => result.current[1]("relevance"));
    expect(result.current[0]).toBe("relevance");
    expect(window.localStorage.getItem("sort.a")).toBe("relevance");
  });
});
