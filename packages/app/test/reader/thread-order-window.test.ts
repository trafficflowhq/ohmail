/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { threadOrderKey } from "@ohmail/app-logic/storage/persisted-ui";
import { useThreadOrder } from "../../src/reader/thread-order.js";

vi.mock("../../src/mail-state/account-display.js", () => ({ useAccountDisplay: () => undefined }));

const mine = "first-account";
const theirs = "second-account";

/** What another window does: the jar changes, the event arrives with whatever it thought was new. */
function anotherWindowChange(key: string | null, newValue: string | null): void {
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
  });
}

beforeEach(() => {
  localStorage.clear();
});

it("follows another window's change to this account's key, and only that one", () => {
  const reader = renderHook(() => useThreadOrder(mine));
  expect(reader.result.current[0]).toBe("bottom");

  localStorage.setItem(threadOrderKey(mine), "top");
  anotherWindowChange(threadOrderKey(theirs), "top");
  expect(reader.result.current[0]).toBe("bottom");

  anotherWindowChange(threadOrderKey(mine), "bottom");
  expect(reader.result.current[0]).toBe("top");

  localStorage.removeItem(threadOrderKey(mine));
  anotherWindowChange(null, null);
  expect(reader.result.current[0]).toBe("bottom");
  reader.unmount();
  localStorage.removeItem(threadOrderKey(mine));
});

it("keeps this window's own write working without an event", () => {
  const reader = renderHook(() => useThreadOrder(mine));
  act(() => reader.result.current[1]("top"));
  expect(reader.result.current[0]).toBe("top");
  expect(localStorage.getItem(threadOrderKey(mine))).toBe("top");
  reader.unmount();
  localStorage.removeItem(threadOrderKey(mine));
});
