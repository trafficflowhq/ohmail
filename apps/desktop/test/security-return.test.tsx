/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useHostedSession } from "../src/DesktopSubscription.js";
import * as bridge from "../src/bridge-fetch.js";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("refreshes enrollment on return from the browser and joins duplicate focus events", async () => {
  let totp = false;
  const read = vi.spyOn(bridge, "bridgeFetch").mockImplementation(async () =>
    new Response(JSON.stringify({ user: { accountId: "birch", twofaEnrolled: { totp, webauthn: false } } })));
  const { result } = renderHook(() => useHostedSession(true, "birch"));
  await waitFor(() => expect(result.current.factors?.totp).toBe(false));
  totp = true;
  act(() => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
  });
  await waitFor(() => expect(result.current.factors?.totp).toBe(true));
  expect(read).toHaveBeenCalledTimes(2);
});
