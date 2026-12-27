/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { threadOrderKey } from "@ohmail/app-logic/storage/persisted-ui";
import { useThreadOrder } from "../../src/reader/thread-order.js";

vi.mock("../../src/mail-state/account-display.js", () => ({ useAccountDisplay: () => undefined }));

const mine = "first-account";

beforeEach(() => {
  localStorage.clear();
});

/** The browser cache hands a tab back with its old content: only a persisted pageshow says so. */
function thaw(persisted: boolean): void {
  act(() => {
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted }));
  });
}

it("rereads the stored order when a thawed tab returns", () => {
  localStorage.setItem(threadOrderKey(mine), "bottom");
  const reader = renderHook(() => useThreadOrder(mine));
  expect(reader.result.current[0]).toBe("bottom");

  // Another window's write, no storage event: only a plain pageshow comes.
  localStorage.setItem(threadOrderKey(mine), "top");
  thaw(false);
  expect(reader.result.current[0]).toBe("bottom");

  // The same jar, now with a thawed pageshow: the hook must reread.
  thaw(true);
  expect(reader.result.current[0]).toBe("top");

  // Key gone, still no storage event: another thawed pageshow gives the default.
  localStorage.removeItem(threadOrderKey(mine));
  thaw(true);
  expect(reader.result.current[0]).toBe("bottom");
  reader.unmount();
  localStorage.clear();
});
