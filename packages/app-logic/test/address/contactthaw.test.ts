/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useAddressView, type AddressDirection } from "../../src/address/archive.js";
import type { EngineMessage } from "@ohmail/wire";
import type { OhmailEngine } from "@ohmail/client-engine";

const address = "correspondent@example.invalid";

it("a mid-import answer is not held, so returning after the import asks again", async () => {
  const directions: AddressDirection[] = [];
  let finished = false;
  const engine = {
    subscribe: () => () => {},
    searchIndexRevision: () => 0,
    drainsCompleted: () => 0,
    serverAddressSearchAvailable: () => true,
    messagesWith: () => ({ items: [], counts: { any: 0, from: 0, to: 0 }, indexing: false }),
    searchAddressServer: (_address: string, opts: { direction: AddressDirection }) => {
      directions.push(opts.direction);
      if (finished)
        return Promise.resolve({
          state: "ready" as const,
          items: [{ id: "later" } as EngineMessage],
          total: 1,
          direction: opts.direction,
        });
      return Promise.resolve({
        state: "ready" as const,
        items: [],
        total: 0,
        direction: opts.direction,
        importing: true,
      });
    },
  } as unknown as OhmailEngine;
  const { result, rerender, unmount } = renderHook(
    (props: { direction: AddressDirection }) =>
      useAddressView({ engine, address, version: 1, direction: props.direction }),
    { initialProps: { direction: "any" as AddressDirection } },
  );
  await act(async () => {});
  rerender({ direction: "from" });
  await act(async () => {});
  rerender({ direction: "to" });
  await act(async () => {});
  expect(directions).toEqual(["any", "from", "to"]);

  // The import finishes: answers now come back complete — one letter, no flag.
  finished = true;
  rerender({ direction: "any" });
  await act(async () => {});
  expect(directions).toEqual(["any", "from", "to", "any"]);
  expect(result.current.archive.state).toBe("ready");
  if (result.current.archive.state === "ready") expect(result.current.archive.importing).toBe(false);
  expect(result.current.items.map((row) => row.hit.message.id)).toEqual(["later"]);

  // `from` was only ever held mid-import, so it is asked again now; `any` is complete and held.
  rerender({ direction: "from" });
  await act(async () => {});
  rerender({ direction: "any" });
  await act(async () => {});
  expect(directions).toEqual(["any", "from", "to", "any", "from"]);
  expect(result.current.items.map((row) => row.hit.message.id)).toEqual(["later"]);
  unmount();
});
