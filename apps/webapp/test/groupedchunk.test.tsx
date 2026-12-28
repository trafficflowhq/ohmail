/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { useContext } from "react";
import { ChunkLoadContext } from "@ohmail/app/frame";
import { BrowserChunkLoads } from "../app/chunk-loads";

/**
 * A route group puts parentheses inside the chunk path: a probe that stops at the first ")" asks
 * about a URL the server never had, calls a healthy build gone, and takes Try again away.
 */
describe("a chunk path with a route group", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function hook() {
    return renderHook(() => useContext(ChunkLoadContext), { wrapper: BrowserChunkLoads });
  }

  function answerFrom(status: number) {
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      asked.push(url);
      return new Response(null, { status: url === `${location.origin}${PATHS[status === 200 ? 0 : 1]}` ? status : 404 });
    }));
    return { asked };
  }

  const PATHS = [
    "/_next/static/chunks/app/(product)/mailbox/page-12345678.js",
    "/_next/static/chunks/app/mailbox/page-12345678.js",
  ];

  it("asks about the whole path past the group parenthesis before judging", async () => {
    const { result } = hook();
    const server = answerFrom(200);
    const replaced = await result.current!.replaced(new Error(`(error: ${PATHS[0]})`));
    expect(replaced).toBe(false);
    expect(server.asked).toEqual([`${location.origin}${PATHS[0]}`]);
  });

  it("still reports a group-free path the server has dropped", async () => {
    const { result } = hook();
    const server = answerFrom(410);
    const replaced = await result.current!.replaced(new Error(`(error: ${PATHS[1]})`));
    expect(replaced).toBe(true);
    expect(server.asked).toEqual([`${location.origin}${PATHS[1]}`]);
  });
});