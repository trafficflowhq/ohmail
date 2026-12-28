/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useAddressView, type AddressDirection } from "../../src/address/archive.js";
import type { EngineMessage } from "@ohmail/wire";
import type { OhmailEngine, ServerAddressOutcome } from "@ohmail/client-engine";

const address = "older@example.invalid";

function letter(id: string): EngineMessage {
  const stamp = new Date(0).toISOString();
  return {
    id,
    accountId: "acct",
    mailboxId: "box",
    threadId: null,
    messageIdHeader: null,
    subject: "Older",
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

it("clears held answers when an importing one lands, so the toggle back asks again", async () => {
  const older = letter("older");
  const queued: Record<string, ServerAddressOutcome[]> = {
    any: [
      { state: "ready", items: [], total: 0, direction: "any" },
      { state: "ready", items: [older], total: 1, direction: "any" },
    ],
    from: [
      { state: "ready", items: [older], total: 1, direction: "from", importing: true },
      { state: "ready", items: [older], total: 1, direction: "from" },
    ],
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
      const next = queued[opts.direction]?.shift();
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
  // The from answer arrives mid-import with the older letter; the empty any held
  // before it must not be handed back when the toggle returns to All.
  rerender({ direction: "from" });
  await act(async () => {});
  rerender({ direction: "any" });
  await act(async () => {});
  expect(directions).toEqual(["any", "from", "any"]);
  expect(result.current.archive.state).toBe("ready");
  if (result.current.archive.state === "ready")
    expect([result.current.archive.total, result.current.archive.importing]).toEqual([1, false]);
  expect(result.current.items.map((row) => row.hit.message.id)).toEqual(["older"]);
  expect(result.current.items.map((row) => row.archiveOnly)).toEqual([true]);

  // The completed one-letter from answer lands, then back to All: from is asked
  // one more time, and the held any answer shows the same letter with nothing asked.
  rerender({ direction: "from" });
  await act(async () => {});
  expect(directions).toEqual(["any", "from", "any", "from"]);
  rerender({ direction: "any" });
  await act(async () => {});
  expect(directions).toEqual(["any", "from", "any", "from"]);
  expect(result.current.items.map((row) => row.hit.message.id)).toEqual(["older"]);
  unmount();
});
