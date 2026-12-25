import type { EngineMessage, TagEntity as TagDTO } from "@ohmail/wire";
import type { EntityReader } from "@ohmail/client-engine";
import { describe, expect, it } from "vitest";
import { messagesByDateDesc, tagsCrossView } from "@ohmail/client-engine";

/**
 * THE LABEL BUCKETS — one walk over the sorted letters fills every tag group.
 *
 * The old shape filtered the whole order once PER TAG, so a mirror with many tags read the
 * labels getter once per message per tag. These tests own the two properties the bucket
 * walk must not lose: the work is one pass (the labels getter is read once per message),
 * and the answer is exactly what the per-tag filter said — same order, same objects, a
 * separate array per group even when the catalog holds the same tag twice.
 */

/** The message builder, copied from the date-order sister test so the fixtures are the same shape. */
function msg(o: { id: string; date: string; labels?: string[] }): EngineMessage {
  return {
    id: o.id,
    accountId: "acct",
    mailboxId: "mb",
    threadId: null,
    messageIdHeader: null,
    subject: `Subject ${o.id}`,
    from: { name: null, address: `${o.id}@example.com` },
    to: [],
    cc: [],
    date: o.date,
    folder: "ohmail/News" as EngineMessage["folder"],
    snippet: `snippet ${o.id}`,
    unread: false,
    hasAttachments: false,
    attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null,
    labels: o.labels ?? [],
    remoteContent: "none",
    updatedAt: o.date,
  };
}

/** A partial reader: fresh array copies per kind, and no version — so the order is the plain sort. */
function readerOf(messages: EngineMessage[], tags: TagDTO[]): EntityReader {
  return {
    get: () => undefined,
    list: <T>(type: string): T[] =>
      (type === "message" ? [...messages] : type === "tag" ? [...tags] : []) as T[],
    entries: () => [],
  } as unknown as EntityReader;
}

/** The answer the per-tag filter gives: every tag mapped to the shared order, filtered by includes. */
function filterAnswer(messages: EngineMessage[], tags: TagDTO[]) {
  const reader = readerOf(messages, tags);
  const order = messagesByDateDesc(reader);
  return tags.map((tag) => ({ tag, messages: order.filter((m) => m.labels.includes(tag.id)) }));
}

/** Every group's messages must be the very objects that went in — never copies. */
function expectOriginalOnly(groups: ReturnType<typeof tagsCrossView>, originals: Set<EngineMessage>) {
  for (const group of groups) {
    for (const m of group.messages) expect(originals.has(m)).toBe(true);
  }
}

const SEED = 127;
let seedState = SEED;

/** The drawn choice: advance the state, then take the value below n. */
function draw(n: number): number {
  seedState = (Math.imul(seedState, 1664525) + 1013904223) >>> 0;
  return Math.floor((seedState / 4294967296) * n);
}

const LABEL_POOL = ["a", "b", "c", "missing"];
const DATE_POOL = ["2026-08-01T09:00:00.000Z", "2026-08-03T09:00:00.000Z", "2026-08-05T09:00:00.000Z"];
const CATALOGS: string[][] = [["a", "b", "c"], [], ["b", "a", "a"]];

/** One drawn fixture: a few letters with tied dates and drawn labels, a catalog drawn from the rotation. */
function drawnFixture(step: number): { messages: EngineMessage[]; tags: TagDTO[] } {
  const tags: TagDTO[] = (CATALOGS[step % CATALOGS.length] ?? []).map((id) => ({
    id,
    name: id,
    hue: "moss",
  }));
  const count = draw(31);
  const messages: EngineMessage[] = [];
  for (let i = 0; i < count; i += 1) {
    const howMany = draw(5);
    const labels: string[] = [];
    for (let k = 0; k < howMany; k += 1) labels.push(LABEL_POOL[draw(LABEL_POOL.length)]!);
    messages.push(msg({ id: `letter-${step}-${i}`, date: DATE_POOL[draw(DATE_POOL.length)]!, labels }));
  }
  return { messages, tags };
}

describe("tagsCrossView bucket walk", () => {
  it("one walk over the letters: every tag gets its share and the labels getter is read once per message", () => {
    const messages: EngineMessage[] = [];
    for (let i = 0; i < 5000; i += 1) {
      messages.push(msg({ id: `letter-${i}`, date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString() }));
    }
    const tags: TagDTO[] = [];
    for (let j = 0; j < 100; j += 1) tags.push({ id: String(j), name: `tag ${j}`, hue: "moss" });
    let reads = 0;
    for (let i = 0; i < messages.length; i += 1) {
      const index = i;
      Object.defineProperty(messages[i]!, "labels", {
        configurable: true,
        get() {
          reads += 1;
          return [String(index % 100)];
        },
      });
    }
    const reader = readerOf(messages, tags);
    const groups = tagsCrossView(reader);
    // The work count, asserted before anything compares the output.
    expect(reads).toBeLessThanOrEqual(5000);
    for (const group of groups) expect(group.messages).toHaveLength(50);
    expect(groups).toEqual(filterAnswer(messages, tags));
    expectOriginalOnly(groups, new Set(messages));
  });

  for (let step = 0; step < 24; step += 1) {
    const fixture = drawnFixture(step);
    it(`drawn case ${step + 1} equals the per-tag filter, seed ${SEED}`, () => {
      const reader = readerOf(fixture.messages, fixture.tags);
      const groups = tagsCrossView(reader);
      expect(groups, `seed ${SEED} step ${step + 1}`).toEqual(filterAnswer(fixture.messages, fixture.tags));
      // A separate array per group — the catalog may name the same tag twice.
      expect(new Set(groups.map((g) => g.messages)).size).toBe(groups.length);
      expectOriginalOnly(groups, new Set(fixture.messages));
    });
  }
});