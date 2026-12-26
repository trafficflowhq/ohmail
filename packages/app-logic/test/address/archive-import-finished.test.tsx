/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useAddressView, type AddressDirection } from "../../src/address/archive.js";
import type { EngineMessage } from "@ohmail/wire";
import type { OhmailEngine, ServerAddressOutcome } from "@ohmail/client-engine";

const address = "older@example.invalid";

function letter(id: string, subject: string): EngineMessage {
  const stamp = new Date(0).toISOString();
  return {
    id,
    accountId: "acct",
    mailboxId: "box",
    threadId: null,
    messageIdHeader: null,
    subject,
    from: { name: null, address },
    to: [{ name: null, address: "kept@example.invalid" }],
    cc: [],
    date: stamp,
    folder: "INBOX",
    snippet: "",
    unread: false,
    hasAttachments: false,
    attachmentCount: 0,
    sensitivity: {
      sensitive: false,
      category: null,
      no_ai: false,
      no_forward: false,
      no_kb: false,
      priority: false,
    },
    triage: null,
    labels: [],
    remoteContent: "none",
    updatedAt: stamp,
  };
}

it("re-asks the answer evicted when a completed one lands, and the later toggle costs nothing", async () => {
  const b = letter("b", "Second");
  /** One queue per direction: the first `any` lands mid-import, the rest after. */
  const held: Record<string, ServerAddressOutcome[]> = {
    any: [
      { state: "ready", items: [], total: 0, direction: "any", importing: true },
      { state: "ready", items: [b], total: 1, direction: "any" },
    ],
    from: [{ state: "ready", items: [b], total: 1, direction: "from" }],
  };
  const directions: AddressDirection[] = [];
  const engine = {
    subscribe: () => () => {},
    searchIndexRevision: () => 0,
    drainsCompleted: () => 0,
    serverAddressSearchAvailable: () => true,
    messagesWith: () => ({ items: [], counts: { any: 0, from: 0, to: 0 }, indexing: false }),
    searchAddressServer: (_address: string, opts: { direction: string }) => {
      directions.push(opts.direction as AddressDirection);
      const next = held[opts.direction]?.shift();
      return Promise.resolve(
        next ?? { state: "ready" as const, items: [], total: 0, direction: opts.direction },
      );
    },
  } as unknown as OhmailEngine;
  const { result, rerender, unmount } = renderHook(
    (props: { direction: AddressDirection }) =>
      useAddressView({ engine, address, version: 1, direction: props.direction }),
    { initialProps: { direction: "any" as AddressDirection } },
  );
  await act(async () => {});
  expect(directions).toEqual(["any"]);

  // The import finishes with the `from` answer. Toggling back to All must ask again,
  // not hand back the empty answer held from mid-import.
  rerender({ direction: "from" });
  await act(async () => {});
  rerender({ direction: "any" });
  await act(async () => {});
  expect(directions).toEqual(["any", "from", "any"]);
  expect(result.current.archive.state).toBe("ready");
  if (result.current.archive.state === "ready") expect(result.current.archive.importing).toBe(false);
  expect(result.current.items.map((row) => row.hit.message.id)).toEqual(["b"]);
  expect(result.current.items.map((row) => row.archiveOnly)).toEqual([true]);

  // Back to `from` again: the completed answer is still held, so it shows at once
  // and nothing is asked a fourth time.
  rerender({ direction: "from" });
  expect(result.current.items.map((row) => row.hit.message.id)).toEqual(["b"]);
  await act(async () => {});
  expect(directions).toEqual(["any", "from", "any"]);
  unmount();
});
