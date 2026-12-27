/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { searchConversationKeyOf } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import { useSearchLive } from "../../src/search/live.js";

const world = vi.hoisted(() => ({
  row: null as EngineMessage | null,
  open: null as ((message: EngineMessage) => void) | null,
  listInput: null as { openResult: EngineMessage | null } | null,
}));

vi.mock("../../src/engine/context.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/engine/context.js")>()),
  useEngine: () => ({ read: () => ({ stampOf: () => 1 }) }),
  useDemoMode: () => false,
  useDerivedVersion: () => 1,
  atStamp: (_s: number, value: unknown) => value,
}));
vi.mock("../../src/reading/presented-mirror.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/reading/presented-mirror.js")>()),
  usePresented: () => ({ get: (_t: string, id: string) => (world.row?.id === id ? world.row : undefined) }),
}));
vi.mock("../../src/consent/partition.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/consent/partition.js")>()),
  usePartition: () => ({ consentView: null, ownAddresses: [] }),
}));
vi.mock("../../src/consent/consent-row.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/consent/consent-row.js")>()),
  useConsent: () => ({ foldersEnabled: false }),
}));
vi.mock("../../src/mail-state/mail-state-binding.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/mail-state/mail-state-binding.js")>()),
  useMailState: () => ({ mailboxes: [] }),
}));
vi.mock("../../src/session/day-clock.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/session/day-clock.js")>()),
  useDayClock: () => new Date("2026-08-01T09:00:00.000Z"),
}));
vi.mock("../../src/keys/zone-nav.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/keys/zone-nav.js")>()),
  useZoneNav: () => {},
}));
vi.mock("../../src/search/search-list.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/search/search-list.js")>()),
  useSearchList: (input: unknown) => {
    world.listInput = input as { openResult: EngineMessage | null };
    return {};
  },
}));
vi.mock("../../src/search/live-open.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/search/live-open.js")>()),
  useSearchOpen: (...fn: unknown[]) => (world.open = fn[3] as (m: EngineMessage) => void),
}));

const mkMsg = (id: string, threadId: string | null): EngineMessage =>
  ({ id, threadId, folder: "INBOX" }) as unknown as EngineMessage;
type Live = Parameters<typeof useSearchLive>;
const args = {
  route: { place: "search", sub: null, open: "A", words: { q: "old" } },
  plan: { columns: 2 },
} as unknown as Live[0];
const own = {
  holds: { held: new Set<string>(), places: new Map<string, string>() },
  rememberedQuery: { current: "old" },
  zone: "UTC",
  tagsEnabled: false,
} as unknown as Live[1];
function mountAndOpen(): { view: ReturnType<typeof renderHook>; first: EngineMessage } {
  world.row = null;
  const first = mkMsg("A", "T");
  const view = renderHook(() => useSearchLive(args, own));
  act(() => (world.open as (m: EngineMessage) => void)(first));
  return { view, first };
}
describe("the open preview follows the mirror's new row", () => {
  it("a reply that moves its thread hands the mirror's new copy to the list", () => {
    const { view, first } = mountAndOpen();
    expect(world.listInput?.openResult, "before any move the opened row stands").toBe(first);
    const moved = mkMsg("A", "U");
    world.row = moved;
    view.rerender();
    expect(world.listInput?.openResult, "the reader's row is the mirror's new copy").toBe(moved);
    expect(searchConversationKeyOf(world.listInput?.openResult!)).toBe(
      searchConversationKeyOf(mkMsg("B", "U")),
    );
    expect(view.result.current.archiveHit, "the archive keeps the row as opened").toBe(first);
  });

  it("without a mirror row the row as opened stands again", () => {
    const { view, first } = mountAndOpen();
    world.row = mkMsg("A", "U");
    view.rerender();
    world.row = null;
    view.rerender();
    expect(world.listInput?.openResult, "the fallback is the row as opened").toBe(first);
  });
});
