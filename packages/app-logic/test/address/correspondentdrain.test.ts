/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useAddressView, type AddressDirection } from "../../src/address/archive.js";
import type { EngineMessage } from "@ohmail/wire";
import type { OhmailEngine, ServerAddressOutcome } from "@ohmail/client-engine";

const address = "correspondent@example.invalid";

const offline: ServerAddressOutcome = { state: "failed", error: "offline", errorClass: "network" };
const rowB: ServerAddressOutcome = {
  state: "ready",
  items: [{ id: "b" } as EngineMessage],
  total: 1,
  direction: "to",
};
/** One stub engine per mount: subscribe holds callbacks, sync counts a drain and wakes every listener. */
function makeEngine(request: (direction: AddressDirection) => Promise<ServerAddressOutcome>): {
  engine: OhmailEngine;
  calls: AddressDirection[];
  sync: () => Promise<void>;
} {
  const calls: AddressDirection[] = [];
  const listeners = new Set<() => void>();
  let drains = 0;
  const engine = {
    subscribe: (cb: () => void) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    searchIndexRevision: () => 0,
    drainsCompleted: () => drains,
    serverAddressSearchAvailable: () => true,
    messagesWith: () => ({ items: [], counts: { any: 0, from: 0, to: 0 }, indexing: false }),
    searchAddressServer: (_addr: string, opts: { direction: AddressDirection }) => {
      calls.push(opts.direction);
      return request(opts.direction);
    },
  };
  const sync = async (): Promise<void> => {
    drains += 1;
    await act(async () => {
      for (const cb of [...listeners]) cb();
    });
  };
  return { engine: engine as unknown as OhmailEngine, calls, sync };
}

it("switching direction mid-outage re-attaches the re-ask rule to the new question", async () => {
  let release!: (value: ServerAddressOutcome) => void;
  const abandoned = new Promise<ServerAddressOutcome>((resolve) => {
    release = resolve;
  });
  let anyAsks = 0;
  let toAsks = 0;
  const { engine, calls, sync } = makeEngine((direction) => {
    if (direction === "any") {
      anyAsks += 1;
      return anyAsks === 4 ? abandoned : Promise.resolve(offline);
    }
    toAsks += 1;
    return toAsks === 1 ? Promise.resolve(offline) : Promise.resolve(rowB);
  });
  const { result, rerender, unmount } = renderHook(
    (props: { direction: AddressDirection }) =>
      useAddressView({ engine, address, version: 1, direction: props.direction }),
    { initialProps: { direction: "any" as AddressDirection } },
  );
  await act(async () => {});
  await sync();
  await sync();
  await sync();
  // The fourth `any` request is still in flight; the reader chooses To them and its first read fails.
  rerender({ direction: "to" });
  await act(async () => {});
  await sync();
  expect(calls).toEqual(["any", "any", "any", "any", "to", "to"]);
  expect(result.current.items.map((row) => row.hit.message.id)).toEqual(["b"]);
  // The abandoned request finally answers — empty — and must not replace the answer on screen.
  await act(async () => {
    release({ state: "ready", items: [], total: 0, direction: "any" });
  });
  expect(result.current.items.map((row) => row.hit.message.id)).toEqual(["b"]);
  unmount();
});

it("staying on one direction asks no more than the rule's ceiling", async () => {
  const { engine, calls, sync } = makeEngine(() => Promise.resolve(offline));
  const { unmount } = renderHook(() => useAddressView({ engine, address, version: 1, direction: "any" }));
  await act(async () => {});
  await sync();
  await sync();
  await sync();
  // The initial read plus three re-asks; a fourth drain asks nothing more.
  expect(calls).toEqual(["any", "any", "any", "any"]);
  unmount();
});
