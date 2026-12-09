/**
 * THE "USE FOLDERS" FLAG COORDINATOR — a review's three findings against the
 * folders slice, held as behaviour rather than as prose:
 *
 *  1. a boot read that resolves AFTER a write must not overwrite the write (user-always-wins,
 *     the product's ordering rule);
 *  2. a confirmed write drains the connection, so the flip's own folder deltas land without a
 *     manual sync;
 *  3. another client's flip is picked up on this session's own next drain, not only at boot.
 *
 * Deferred promises stand in for the two requests, so the exact interleaving codex named is
 * driven directly rather than hoped for.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { withoutComments } from "../../../scripts/lib/source-scan.mjs";
import { describe, expect, it } from "vitest";
import { readFoldersEnabled, writeSignature } from "../src/net/consent";











/* The phone writes a mailbox's signature where web and desktop read it. */
describe("a signature written on the phone", () => {
  const asked: string[] = [];
  const session = (status: number, body: unknown) => ({
    profile: { origin: "https://srv.test", accountId: "a" },
    fetch: async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? "GET"} ${url} ${typeof init?.body === "string" ? init.body : ""}`.trim());
      if (status === 0) throw new Error("offline");
      return { status, json: async () => body } as unknown as Response;
    },
  }) as unknown as Parameters<typeof readFoldersEnabled>[0];



  it("the read carries the markup, whose signature each is, and where a change went", async () => {
    const ans = await readFoldersEnabled(session(200, {
      foldersEnabledAt: null,
      signatures: { m1: "Ada", m2: "Bold Ada" },
      signaturesHtml: { m2: "<p><b>Bold</b> Ada</p>", m3: 7 },
      signatureSources: { m1: "local", m2: "organizer", m3: "elsewhere" },
      signatureChanges: { m1: { state: "refused", holder: "Laptop", refusal: "unreadable" }, m2: { state: "nonsense" } },
    }));
    expect(ans!.signaturesHtml).toEqual({ m2: "<p><b>Bold</b> Ada</p>" });
    expect(ans!.signatureSources).toEqual({ m1: "local", m2: "organizer" });
    expect(ans!.signatureChanges).toEqual({ m1: { state: "refused", holder: "Laptop", refusal: "unreadable" } });
  });

  it("writes text alone for one mailbox, blank as none, and answers the echo", async () => {
    asked.length = 0;
    const echo = { signatures: { m1: "Ada" }, signaturesHtml: {}, signatureSources: { m1: "local" }, signatureChanges: { m1: { state: "asked", holder: null, refusal: null } } };
    expect(await writeSignature(session(200, echo), "m1", "Ada")).toEqual({
      signatures: { m1: "Ada" }, signaturesHtml: {}, signatureSources: { m1: "local" },
      signatureChanges: { m1: { state: "asked", holder: null, refusal: null } },
    });
    await writeSignature(session(200, { ...echo, signatures: {} }), "m1", "   ");
    expect(asked).toEqual([
      `PATCH https://srv.test/consent/settings {"signatures":{"m1":"Ada"}}`,
      `PATCH https://srv.test/consent/settings {"signatures":{"m1":null}}`,
    ]);
    await expect(writeSignature(session(403, {}), "m1", "x")).rejects.toThrow();
    // An echo without the map stored nothing this phone can show.
    await expect(writeSignature(session(200, {}), "m1", "x")).rejects.toThrow();
  });

});
