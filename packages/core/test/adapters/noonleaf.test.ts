import { describe, expect, it } from "vitest";
import { ImapAdapter } from "../../src/adapters/imap.js";

/**
 * A server that repeats a section with a zero-byte reply must not erase the text already collected
 * for that UID: an older import that returns the same section twice could wipe the letter's body.
 */
type SlimProbe = {
  fetchSlim(
    take: readonly number[], folder: string, uidValidity: bigint,
    deadline: { check(folder: string): void }, known: ReadonlySet<string>,
  ): Promise<{ creates: { raw: Buffer }[]; unanswered: number[] }>;
};

function probe(replies: Buffer[]): SlimProbe {
  const client = {
    async *fetch(range: readonly number[], query: { headers?: boolean }) {
      void range;
      if (query.headers) {
        const headers = Buffer.from("Message-ID: <fixture@example.test>\r\nSubject: Schedule\r\n\r\n");
        yield { uid: 1, seq: 1, headers, bodyStructure: { type: "text/plain" } };
      } else {
        for (const buffer of replies) yield { uid: 1, seq: 1, bodyParts: new Map([["1", buffer]]) };
      }
    },
  };
  return Object.assign(Object.create(ImapAdapter.prototype), { client, noteMimeRow: () => 0 }) as SlimProbe;
}

describe("the slim fetch keeps the text of a letter when a section repeats empty", () => {
  it("keeps the nonempty reply when the server sends it first", async () => {
    const headers = Buffer.from("Message-ID: <fixture@example.test>\r\nSubject: Schedule\r\n\r\n");
    const { creates, unanswered } = await probe([Buffer.from("Meet at noon"), Buffer.alloc(0)])
      .fetchSlim([1], "INBOX", 1n, { check() {} }, new Set());
    expect(unanswered).toEqual([]);
    expect(creates).toHaveLength(1);
    expect(creates[0]!.raw.equals(Buffer.concat([headers, Buffer.from("Meet at noon\r\n")]))).toBe(true);
  });

  it("keeps the nonempty reply when the server sends it last", async () => {
    const headers = Buffer.from("Message-ID: <fixture@example.test>\r\nSubject: Schedule\r\n\r\n");
    const { creates, unanswered } = await probe([Buffer.alloc(0), Buffer.from("Meet at noon")])
      .fetchSlim([1], "INBOX", 1n, { check() {} }, new Set());
    expect(unanswered).toEqual([]);
    expect(creates).toHaveLength(1);
    expect(creates[0]!.raw.equals(Buffer.concat([headers, Buffer.from("Meet at noon\r\n")]))).toBe(true);
  });

  it("still accepts a sole empty section as answered", async () => {
    const headers = Buffer.from("Message-ID: <fixture@example.test>\r\nSubject: Schedule\r\n\r\n");
    const { creates, unanswered } = await probe([Buffer.alloc(0)])
      .fetchSlim([1], "INBOX", 1n, { check() {} }, new Set());
    expect(unanswered).toEqual([]);
    expect(creates).toHaveLength(1);
    expect(creates[0]!.raw.equals(Buffer.concat([headers, Buffer.from("\r\n")]))).toBe(true);
  });
});