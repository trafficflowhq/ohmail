/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useAddressFirst } from "../../src/mailboxes/connect/address-first.js";

afterEach(cleanup);

const choose = vi.fn();
/** One deferred per domain: the lookup stays out until the test settles it. */
const settles = new Map<string, (value: unknown) => void>();
const lookup = vi.fn(
  (body: { domain: string }): Promise<unknown> =>
    new Promise<unknown>((resolve) => {
      settles.set(body.domain, resolve);
    }),
);

function open(address: string) {
  return renderHook(
    ({ at }: { at: string }) => useAddressFirst({ address: at, lookup, chosen: null, choose }),
    { initialProps: { at: address } },
  );
}

it("returning to a domain still being looked up keeps its notice until the answer lands", async () => {
  const { result, rerender } = open("someone@alpha.example");

  act(() => result.current.lookUp());
  expect(result.current.looking).toBe(true);

  rerender({ at: "someone@beta.example" });
  act(() => result.current.lookUp());
  rerender({ at: "someone@alpha.example" });
  act(() => result.current.lookUp());

  expect(result.current.looking).toBe(true);
  expect(lookup).toHaveBeenCalledTimes(2);

  await act(async () => {
    settles.get("beta.example")?.(null);
  });
  expect(result.current.looking).toBe(true);

  await act(async () => {
    settles.get("alpha.example")?.(null);
  });
  expect(result.current.looking).toBe(false);
  expect(result.current.unanswered).toBe(false);
});
