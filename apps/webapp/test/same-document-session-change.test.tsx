/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSignedOutElsewhere } from "../app/(product)/mailbox/useSignedOutElsewhere";
import { postSessionChange, setSignedOutLeaveForTest } from "../app/signed-out-signal";

afterEach(() => {
  document.cookie = "tf_owner=; Path=/; Max-Age=0";
  setSignedOutLeaveForTest(null);
});

it("a replacement session in the same document closes the old mailbox immediately", () => {
  document.cookie = "tf_owner=previous-account; Path=/";
  const leave = vi.fn();
  setSignedOutLeaveForTest(leave);
  const resolveOwner = vi.fn();
  const { result } = renderHook(() => useSignedOutElsewhere(false, resolveOwner));

  act(() => {
    document.cookie = "tf_owner=replacement-account; Path=/";
    postSessionChange();
  });

  expect(result.current.accountChanged).toBe(true);
  expect(leave).toHaveBeenCalledTimes(1);
  expect(resolveOwner).not.toHaveBeenCalled();
});
