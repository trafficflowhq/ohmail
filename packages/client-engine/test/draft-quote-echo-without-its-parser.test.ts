import type { EngineMutation } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import { HttpAdapter } from "../src/index.js";

/* The parser's file does not load: offline, or a server that carries a newer app. */
vi.mock("../src/adapters/canonical-quote.js", () => {
  throw new TypeError("Failed to fetch dynamically imported module");
});

const quote = (words: string) => `<blockquote data-quoted-history="edited"><p>${words}</p></blockquote>`;

describe("an edited quote that cannot be compared", () => {
  it.each([
    ["the first save", "draft_save", null, "draft-created"],
    ["a later save", "draft_save", "draft-1", "draft-1"],
    ["a send that makes the row", "mail_send", undefined, "draft-created"],
    ["a send of a row", "mail_send", "draft-1", "draft-1"],
  ] as const)("%s names the row the server has, and nothing is sent", async (_, kind, draftId, row) => {
    const asked: string[] = [];
    const adapter = new HttpAdapter({
      baseUrl: "http://localhost",
      fetch: async (url, init) => {
        asked.push(`${init?.method} ${new URL(url, "http://localhost").pathname}`);
        return Response.json({
          id: row, bcc: [], mailboxId: "mbx-1", contentRevision: "a".repeat(64), html: quote("Tea &amp; cake"),
        });
      },
    });
    const save = adapter.mutate(
      {
        kind, draftId, mailboxId: "mbx-1", inReplyTo: null, inReplyToMessageId: null, subject: "Tea", body: "Tea",
        to: [{ name: null, address: "chosen@example.com" }], html: quote("Tea &#38; cake"),
      } as unknown as EngineMutation,
      { idempotencyKey: "no-parser" },
    );
    await expect(save).rejects.toMatchObject({ code: "draft_unsaved", retryable: false, entityId: row });
    expect(asked).toEqual([draftId ? "PUT /drafts/draft-1" : "POST /drafts"]);
  });
});
