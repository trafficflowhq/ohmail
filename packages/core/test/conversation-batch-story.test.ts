import { describe, it, expect } from "vitest";
import { foldThreads, type FoldThread, type ThreadResolutionInput } from "../src/threading.js";
import type { EmailAddress } from "@ohmail/wire";

type Letter = Omit<ThreadResolutionInput, "emitMessageUpdate">;

const ACCOUNT = "shared-account";
const OAK_ROOT = "oak-root@example.invalid";
const ASH_ROOT = "ash-root@example.invalid";
const NOON = Date.UTC(2026, 2, 14, 12);
const HOUR = 60 * 60 * 1000;
const REPLIES = [
  "alder@example.invalid",
  "birch@example.invalid",
  "cedar@example.invalid",
  "dune@example.invalid",
];
const OAK_KEEPER = "keeper.oak@example.invalid";
const ASH_KEEPER = "keeper.ash@example.invalid";

function address(value: string): EmailAddress {
  return { name: null, address: value };
}

function letter(input: {
  id: string;
  header: string;
  subject: string;
  who: string[];
  date: Date | null;
  references?: string[];
}): Letter {
  return {
    accountId: ACCOUNT,
    messageId: input.id,
    messageIdHeader: input.header,
    headers: input.references ? { references: input.references } : undefined,
    subject: input.subject,
    participants: input.who.map(address),
    date: input.date,
  };
}

/** The run's own draw: one step of the stated generator, then an index into `choices`. */
function drawer(seed: number) {
  let s = seed;
  return (choices: number): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 4294967296) * choices);
  };
}

interface World {
  threads: Map<string, FoldThread>;
  counter: number;
  oak: string;
  ash: string;
}

/** Later calls carry the threads the earlier ones made or changed, replacing records by id. */
function carry(world: World, fold: { created: FoldThread[]; updated: FoldThread[] }): void {
  for (const t of fold.created) world.threads.set(t.id, t);
  for (const t of fold.updated) world.threads.set(t.id, t);
}

function foldOne(world: World, l: Letter) {
  return foldThreads({
    letters: [l],
    parents: [],
    threads: [...world.threads.values()],
    newId: () => `fold-thread-${(world.counter += 1)}`,
  });
}

/** Two roots in one initial call, empty parents and threads, one distinct participant each. */
function freshWorld(): World {
  const world: World = { threads: new Map(), counter: 0, oak: "", ash: "" };
  const first = foldThreads({
    letters: [
      letter({ id: "oak-opening", header: OAK_ROOT, subject: "Oak story", who: [OAK_KEEPER], date: null }),
      letter({ id: "ash-opening", header: ASH_ROOT, subject: "Ash story", who: [ASH_KEEPER], date: null }),
    ],
    parents: [],
    threads: [],
    newId: () => `fold-thread-${(world.counter += 1)}`,
  });
  expect(first.created.length).toBe(2);
  world.oak = first.threadOf[0]!;
  world.ash = first.threadOf[1]!;
  expect(world.oak).not.toBe(world.ash);
  carry(world, first);
  expect(world.threads.size).toBe(2);
  return world;
}

describe("foldThreads over two interleaved conversations", () => {
  it("pins the first three replies at oak: a grow updates, a case-only repeat owes nothing", () => {
    const world = freshWorld();
    const subject = "Oak story";

    const first = foldOne(
      world,
      letter({ id: "oak-reply-first", header: "oak-reply-first@example.invalid", subject,
        who: ["alder@example.invalid"], date: new Date(NOON), references: [`<${OAK_ROOT}>`] }),
    );
    expect(first.threadOf).toEqual([world.oak]);
    expect(first.changesOf[0]).toEqual([{ entityType: "thread", entityId: world.oak, op: "update" }]);
    carry(world, first);
    const afterFirst = world.threads.get(world.oak)!;
    expect(afterFirst.participants.map((p) => p.address.toLowerCase()).sort())
      .toEqual([OAK_KEEPER, "alder@example.invalid"].sort());
    expect(afterFirst.lastMessageAt).toEqual(new Date(NOON));

    const second = foldOne(
      world,
      letter({ id: "oak-reply-second", header: "oak-reply-second@example.invalid", subject,
        who: ["birch@example.invalid"], date: new Date(NOON - HOUR), references: [`<${OAK_ROOT}>`] }),
    );
    // The earlier date does not move the thread back, but the new participant still owes an update.
    expect(second.threadOf).toEqual([world.oak]);
    expect(second.changesOf[0]).toEqual([{ entityType: "thread", entityId: world.oak, op: "update" }]);
    carry(world, second);
    const afterSecond = world.threads.get(world.oak)!;
    expect(afterSecond.participants.length).toBe(3);
    expect(afterSecond.lastMessageAt).toEqual(new Date(NOON));

    const third = foldOne(
      world,
      letter({ id: "oak-reply-third", header: "oak-reply-third@example.invalid", subject,
        who: ["BIRCH@EXAMPLE.INVALID"], date: new Date(NOON), references: [`<${OAK_ROOT}>`] }),
    );
    // Same participant, other case, same date: nothing grows, nothing advances.
    expect(third.threadOf).toEqual([world.oak]);
    expect(third.changesOf[0]).toEqual([]);
    carry(world, third);
    const afterThird = world.threads.get(world.oak)!;
    expect(afterThird.participants.map((p) => p.address.toLowerCase()).sort())
      .toEqual([OAK_KEEPER, "alder@example.invalid", "birch@example.invalid"].sort());
    expect(afterThird.lastMessageAt).toEqual(new Date(NOON));
    expect(world.threads.size).toBe(2);
  });

  for (const seed of [15, 41]) {
    it(`keeps every out-of-order reply inside the drawn root's thread (seed ${seed})`, () => {
      const world = freshWorld();
      const draw = drawer(seed);
      const expected = new Map([
        ["oak", { root: OAK_ROOT, subject: "Oak story", people: new Set([OAK_KEEPER]), newest: null as number | null, threadId: world.oak }],
        ["ash", { root: ASH_ROOT, subject: "Ash story", people: new Set([ASH_KEEPER]), newest: null as number | null, threadId: world.ash }],
      ]);

      for (let step = 0; step < 32; step += 1) {
        const which = draw(2) === 0 ? "oak" : "ash";
        const want = expected.get(which)!;
        const base = REPLIES[draw(4)]!;
        const who = draw(2) === 0 ? base : base.toUpperCase();
        const pick = draw(4);
        const date = pick === 0 ? null : pick === 1 ? new Date(NOON) : pick === 2 ? new Date(NOON - HOUR) : new Date(NOON + HOUR);
        const at = `seed ${seed}, step ${step}, ${which} root`;
        const fold = foldOne(
          world,
          letter({ id: `reply-${which}-${step}-${seed}`, header: `reply-${which}-${step}-${seed}@example.invalid`,
            subject: want.subject, who: [who], date, references: [`<${want.root}>`] }),
        );

        // No new thread ever: the reply names the drawn root's original thread and only that.
        expect(fold.created, at).toEqual([]);
        expect(fold.threadOf, at).toEqual([want.threadId]);
        for (const change of fold.changesOf[0]!) {
          expect(change, at).toEqual({ entityType: "thread", entityId: want.threadId, op: "update" });
        }

        // The per-root tracking, kept independently of what foldThreads decided.
        want.people.add(who.toLowerCase());
        if (date !== null && (want.newest === null || date.getTime() > want.newest)) {
          want.newest = date.getTime();
        }
        carry(world, fold);
        const thread = world.threads.get(want.threadId)!;
        expect(new Set(thread.participants.map((p) => p.address.toLowerCase())), at).toEqual(want.people);
        expect(thread.lastMessageAt?.getTime() ?? null, at).toEqual(want.newest);
      }
      expect(world.threads.size).toBe(2);
    });
  }
});