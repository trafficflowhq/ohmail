/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRemoteImages } from "../../src/reader/remote-images.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * A picture AT the inclusive per-part ceiling must survive the base64 estimate: sizes whose byte
 * count is not a multiple of three carry `=` padding in the URI, and counting the padding as data
 * reads the picture two bytes past the ceiling — one megabyte-sized picture refused for its own
 * padding. The sizes here step across the ceiling: one under, one exactly at, one over.
 */

const message = "m";
const urls = [
  "https://pictures.example/a.png",
  "https://pictures.example/b.png",
  "https://pictures.example/c.png",
];
const sizes = [4194303, 4194304, 4194305];
const uris = sizes.map((n) => `data:image/png;base64,${Buffer.alloc(n).toString("base64")}`);

describe("the per-part ceiling on what arrived", () => {
  afterEach(cleanup);

  it("keeps the pictures at and under the ceiling, and refuses the one past it", async () => {
    const wire = {
      fetch: vi.fn((_id: string, url: string) => Promise.resolve(uris[urls.indexOf(url)] ?? null)),
      record: vi.fn(async (_id: string) => undefined),
    };
    const { result } = renderHook(() =>
      useRemoteImages({ onFailed: vi.fn(), mode: "auto", loadPixels: false, wire }),
    );

    await act(async () => {
      result.current!.needRemote!(message, urls);
    });

    const got = result.current!.resolvedFor(message);
    expect(got.size).toBe(2);
    expect([...got.keys()]).toEqual([urls[0], urls[1]]);
    expect(got.get(urls[0]!)).toBe(uris[0]);
    expect(got.get(urls[1]!)).toBe(uris[1]);
  });
});
