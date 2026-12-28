/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useWrites } from "../../src/mailboxes/first-run/use-writes.js";

/** A promise the test resolves or rejects by hand; it ignores any abort signal. */
interface Deferred {
  readonly promise: Promise<void>;
  resolve(): void;
  reject(reason: Error): void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mount() {
  const setAt = vi.fn();
  const view = renderHook(() =>
    useWrites({ step: "ai", rerun: true, setAt, refresh: () => Promise.resolve(), factor: false }),
  );
  return { ...view, setAt };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("a late refusal of a replaced run leaves the current setup step busy", async () => {
  const { result, setAt } = mount();
  const first = deferred();
  const second = deferred();
  act(() => {
    void result.current.run(() => first.promise);
  });
  act(() => {
    void result.current.run(() => second.promise, "summary");
  });

  await act(async () => {
    first.reject(new Error("old"));
  });
  expect(result.current.busy).toBe(true);
  expect(result.current.problem).toBe(null);
  expect(setAt).not.toHaveBeenCalled();

  await act(async () => {
    second.resolve();
  });
  expect(result.current.busy).toBe(false);
  expect(result.current.problem).toBe(null);
  expect(setAt).toHaveBeenCalledTimes(1);
  expect(setAt).toHaveBeenCalledWith("summary");
});

it("a finished run that was unmounted mid-flight stays quiet", async () => {
  const { result, unmount, setAt } = mount();
  const run = deferred();
  act(() => {
    void result.current.run(() => run.promise, "summary");
  });
  unmount();
  await act(async () => {
    run.resolve();
  });
  expect(setAt).not.toHaveBeenCalled();
});

it("a sole refusal still says its sentence and stays on the re-run step", async () => {
  const { result, setAt } = mount();
  const run = deferred();
  act(() => {
    void result.current.run(() => run.promise);
  });
  await act(async () => {
    run.reject(new Error("old"));
  });
  expect(result.current.busy).toBe(false);
  expect(result.current.problem).not.toBe(null);
  expect(setAt).toHaveBeenCalledTimes(1);
  expect(setAt).toHaveBeenCalledWith("ai");
});
