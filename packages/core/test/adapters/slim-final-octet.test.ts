import { describe, expect, it } from "vitest";
import { ImapAdapter } from "../../src/adapters/imap.js";

/**
 * A UTF-8 subject ending on byte 0xa0 — the last byte of "à" and of Cyrillic capital Er — lost that
 * byte in the slim fetch: the header block was trimmed as Unicode text over its Latin-1 view, and
 * byte 0xa0 is the no-break space there, which Unicode reads as whitespace.
 */
type SlimProbe = {
  fetchSlim(
    take: readonly number[], folder: string, uidValidity: bigint,
    deadline: { check(folder: string): void }, known: ReadonlySet<string>,
  ): Promise<{ creates: { raw: Buffer }[]; unanswered: number[] }>;
};

function probe(headers: Buffer): SlimProbe {
  const client = {
    async *fetch(range: readonly number[], query: { headers?: boolean }) {
      void range;
      if (query.headers) yield { uid: 1, seq: 1, headers, bodyStructure: { type: "text/plain" } };
      else yield { uid: 1, seq: 1, bodyParts: new Map([["1", Buffer.from("Hi")]]) };
    },
  };
  return Object.assign(Object.create(ImapAdapter.prototype), { client, noteMimeRow: () => 0 }) as SlimProbe;
}

async function slimmedRaw(headers: Buffer): Promise<Buffer> {
  const { creates, unanswered } = await probe(headers).fetchSlim([1], "INBOX", 1n, { check() {} }, new Set());
  expect(unanswered).toEqual([]);
  expect(creates).toHaveLength(1);
  return creates[0]!.raw;
}

describe("the slim fetch keeps the last character of a UTF-8 subject", () => {
  it("keeps byte 0xa0 behind an accented a", async () => {
    const original = Buffer.from("Message-ID: <fixture@example.test>\r\nSubject: Voilà\r\n\r\n");
    const expected = Buffer.concat([original, Buffer.from("Hi\r\n")]);
    expect((await slimmedRaw(original)).equals(expected)).toBe(true);
  });

  it("keeps byte 0xa0 behind Cyrillic capital Er", async () => {
    const original = Buffer.from("Message-ID: <fixture@example.test>\r\nSubject: Р\r\n\r\n");
    const expected = Buffer.concat([original, Buffer.from("Hi\r\n")]);
    expect((await slimmedRaw(original)).equals(expected)).toBe(true);
  });

  it("still trims trailing spaces, tabs and line endings after ASCII text", async () => {
    const raw = await slimmedRaw(Buffer.from("Message-ID: <fixture@example.test>\r\nSubject: Test \t\r\n\r\n"));
    expect(raw.toString("latin1")).toBe("Message-ID: <fixture@example.test>\r\nSubject: Test\r\n\r\nHi\r\n");
  });
});