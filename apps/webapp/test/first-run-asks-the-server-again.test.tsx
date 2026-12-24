/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

/** Setup asks about AI by what `/hello` says of the server: an answer that did not come is asked for again. */
const hello = vi.hoisted(() => vi.fn());
vi.mock("../app/hello", () => ({ SELF_HOST_BUILD: true, serverHello: hello }));
const account = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("../app/api-client", async (original) => ({
  ...(await original<typeof import("../app/api-client")>()), aiSettings: { get: account.get, set: vi.fn() },
}));
const { useCloudFirstRun } = await import("../app/(product)/mailbox/useCloudFirstRun");

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("a server whose first answer failed is asked again, and is unknown until it has answered", async () => {
  vi.useFakeTimers();
  account.get.mockResolvedValue({ aiEnabled: true, aiAnswered: false });
  hello.mockResolvedValueOnce(null).mockResolvedValue({ features: { ai: true } });
  const { result } = renderHook(() => useCloudFirstRun(false));
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(result.current).toBeDefined();
  expect(result.current!.selfhostAi).toBeUndefined();
  await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
  expect(result.current!.selfhostAi).toBe(true);
  expect(hello).toHaveBeenCalledTimes(2);
});
