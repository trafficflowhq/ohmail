/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { useOhboxUnread } from "../../src/ohbox/rail-count.js";

/** The mirror's rows, its stamp, the mail state's answer — all mutable between renders. */
const harness = vi.hoisted(() => {
  const world = { stamp: 1, store: true, rows: [] as EngineMessage[] };
  const mail = { state: { settled: false, owed: false } };
  const listSpy = vi.fn((type: string) => (type === "message" ? world.rows : []));
  const stamp = () => world.stamp;
  const reader = { get: () => undefined, list: listSpy, version: stamp, stampExcept: stamp };
  return { world, mail, listSpy, reader, engine: { openRowHeld: () => null } };
});

vi.mock("../../src/engine/context.js", () => ({
  useEngine: () => harness.engine,
  useDerivedVersion: () => harness.world.stamp,
}));
vi.mock("../../src/reading/presented-mirror.js", () => ({ usePresented: () => harness.reader }));
vi.mock("../../src/mail-state/mail-state-binding.js", () => ({ useMailState: () => harness.mail }));

afterEach(() => {
  cleanup();
  harness.world.stamp = 1;
  harness.world.store = true;
  harness.listSpy.mockClear();
});

const base = { subject: "Project", folder: "INBOX", mailboxId: "box", to: [], cc: [], labels: [] };

/** Eight rows, every fourth one unread, each thirty minutes below the last. */
function drawn(): EngineMessage[] {
  const top = Date.UTC(2026, 11, 28);
  return Array.from({ length: 8 }, (_, i) => ({
    ...base,
    triage: null,
    id: `m${i}`,
    threadId: `t${i % 6}`,
    date: new Date(top - i * 1800000).toISOString(),
    updatedAt: new Date(top).toISOString(),
    from: { name: "Sender", address: `sender.${i}@example.invalid` },
    unread: i % 4 === 0,
  })) as unknown as EngineMessage[];
}

const listings = () => harness.listSpy.mock.calls.filter(([type]) => type === "message").length;

it("withholds without listing, counts once allowed, and rests at zero when all is read", () => {
  Object.assign(harness.mail.state, { settled: true, owed: true });
  harness.world.rows = drawn();
  const { result, rerender } = renderHook(() => useOhboxUnread(harness.world.store));
  const show = (settled: boolean, owed: boolean, store: boolean) => {
    Object.assign(harness.mail.state, { settled, owed });
    harness.world.store = store;
    rerender();
  };

  expect(result.current).toBe(null);
  expect(listings()).toBe(0);
  show(false, false, true);
  expect(result.current).toBe(null);
  expect(listings()).toBe(0);
  show(true, false, false);
  expect(result.current).toBe(null);
  expect(listings()).toBe(0);

  show(true, false, true);
  expect(result.current).toBe(2);
  expect(listings()).toBeGreaterThan(0);

  harness.world.rows = harness.world.rows.map((row) => ({ ...row, unread: false }));
  harness.world.stamp = 2;
  show(true, false, true);
  expect(result.current).toBe(0);
});
