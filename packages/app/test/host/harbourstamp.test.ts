/** @vitest-environment jsdom */
import { fragmentAddress } from "../../src/host/browser/address.js";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => window.history.replaceState(null, "", "#"));

it("closes the letter even when the browser refuses the history mark", () => {
  window.history.replaceState(null, "", "#/history/m/a");
  const address = fragmentAddress(window);
  const heard = vi.fn();
  const stop = address.subscribe(heard);
  const replace = vi.spyOn(window.history, "replaceState").mockImplementation(() => {
    throw new DOMException("limited", "SecurityError");
  });
  try {
    expect(() => address.write("#/history", "push", "closed")).not.toThrow();
    expect(address.read()).toBe("#/history");
    expect(heard).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    replace.mockRestore();
  }
});

it("closes the letter with a working history and remembers it", () => {
  window.history.replaceState(null, "", "#/history/m/a");
  const address = fragmentAddress(window);
  const heard = vi.fn();
  const stop = address.subscribe(heard);
  try {
    address.write("#/history", "push", "closed");
    expect(address.read()).toBe("#/history");
    expect(heard).toHaveBeenCalledTimes(1);
    expect(address.readerClosed?.()).toBe(true);
  } finally {
    stop();
  }
});
