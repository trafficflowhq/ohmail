/** @vitest-environment jsdom */
/** Opening blank Search must not walk every conversation's squares until a row asks. */
import { renderHook } from "@testing-library/react";
import type { EntityReader } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useConversationMarks } from "../../src/search/live.js";

const world = vi.hoisted(() => ({ version: { v: 1 } }));
vi.mock("../../src/engine/context.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/engine/context.js")>()),
  useDerivedVersion: () => world.version.v,
}));

function mkMsg(p: Partial<EngineMessage> & { id: string }): EngineMessage {
  return {
    accountId: "a",
    mailboxId: "mb",
    threadId: "T",
    messageIdHeader: null,
    subject: `s-${p.id}`,
    from: { name: "N", address: "n@example.invalid" },
    to: [],
    cc: [],
    date: "2026-08-01T09:00:00.000Z",
    arrivedAt: "2026-08-01T09:00:00.000Z",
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
    updatedAt: "2026-08-01T09:00:00.000Z",
    ...p,
  } as EngineMessage;
}
const at = (minutes: number): string => new Date(Date.UTC(2026, 7, 1, 9, minutes)).toISOString();
function readerOf(messages: EngineMessage[]): { reader: EntityReader; scans: () => number } {
  const list = vi.fn(<T>(type: string): T[] => (type === "message" ? (messages as T[]) : []));
  const scans = (): number => list.mock.calls.filter(([type]) => type === "message").length;
  const reader = {
    list,
    get: <T>(type: string, id: string) =>
      (type === "message" ? messages.find((m) => m.id === id) : undefined) as T | undefined,
    entries: <T>(type: string) =>
      (type === "message" ? messages : []).map((entity, i) => ({
        id: entity.id,
        entity: entity as T,
        seq: i,
      })),
    version: () => world.version.v,
  };
  return { reader: reader as unknown as EntityReader, scans };
}

describe("conversation marks are built on demand", () => {
  afterEach(() => {
    world.version.v = 1;
  });

  it("mounting walks nothing, not even for a letter that stands alone", () => {
    const msgs = [mkMsg({ id: "a", date: at(0), unread: true }), mkMsg({ id: "b", date: at(1) })];
    const { reader, scans } = readerOf(msgs);
    const { result } = renderHook(() => useConversationMarks(reader));
    expect(scans(), "mount alone must not walk the messages").toBe(0);
    const alone = mkMsg({ id: "h", threadId: null });
    expect(result.current(alone)).toBeUndefined();
    expect(scans(), "asking about a stand-alone copy must not walk either").toBe(0);
  });

  it("the first ask builds once; a moved mirror rebuilds only when asked again", () => {
    const msgs = [mkMsg({ id: "a", date: at(0), unread: true }), mkMsg({ id: "b", date: at(1) })];
    const { reader, scans } = readerOf(msgs);
    const { result, rerender } = renderHook(() => useConversationMarks(reader));
    expect(result.current(msgs[0]!)).toEqual(["unread", "read"]);
    const afterFirstAsk = scans();
    expect(afterFirstAsk).toBeGreaterThan(0);
    expect(result.current(msgs[1]!), "the sister row answers from the same marks").toBe(
      result.current(msgs[0]!),
    );
    expect(scans(), "a second row must not scan again").toBe(afterFirstAsk);
    msgs[0] = mkMsg({ id: "a", date: at(0) });
    world.version.v = 2;
    rerender();
    expect(scans(), "a new version must not scan until asked").toBe(afterFirstAsk);
    expect(result.current(msgs[0]!)).toEqual(["read", "read"]);
    expect(scans(), "asking again after the mirror moved scans again").toBeGreaterThan(afterFirstAsk);
  });
});
