/**
 * The extended download name must escape what RFC 5987's attr-char does not list — apostrophe,
 * parentheses and star. `encodeURIComponent` leaves those literal and some clients then read them
 * as part delimiters, so the route escapes them by hand after encoding.
 *
 * Driven through `GET /attachments/:id` with the fetch stubbed at the service seam — the same
 * successful-byte fixture the response-headers suite uses — because the claim is about the header
 * the route builds, not the encoding function in isolation.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { attachments as attachmentsTbl } from "@trafficflow/db";
import { AttachmentsService } from "@trafficflow/services";
import { createApp, apiRoutes, type ApiDeps } from "@trafficflow/api";
import { makeDeps, seedSession, seedMessage, req, FIXED_NOW } from "./helpers.js";

const NOSNIFF = "nosniff";

afterEach(() => {
  vi.restoreAllMocks();
});

/** GET /attachments/:id with the fetch stubbed at the service seam, like the sister's fixture. */
async function download(filename: string | null) {
  const { db, deps } = await makeDeps();
  const session = await seedSession(db, { now: FIXED_NOW, lastTwofaAt: FIXED_NOW });
  const { id: messageId } = await seedMessage(db, { accountId: session.accountId, folder: "INBOX" });
  const [att] = await db.insert(attachmentsTbl).values({
    accountId: session.accountId, messageId, filename: filename ?? "note.txt",
    contentType: "text/plain", sizeBytes: 5, inline: false, partId: "2",
  }).returning();
  const bytes = new Uint8Array([0x68, 0x65, 0x6c, 0x6c, 0x6f]);
  vi.spyOn(AttachmentsService.prototype, "fetchBytes").mockResolvedValue({
    contentType: "text/plain", filename, body: bytes,
  } as Awaited<ReturnType<AttachmentsService["fetchBytes"]>>);

  const app = createApp(apiRoutes);
  const response = await app.handle(
    req("GET", `/attachments/${att!.id}`, { bearer: session.token }),
    { ...deps, session: null } as ApiDeps,
  );
  return { response, bytes };
}

describe("the extended download name escapes attr-char punctuation", () => {
  it("escapes apostrophe, parentheses and star, keeping the quoted ASCII name", async () => {
    const { response, bytes } = await download("O'Neil (1)*.pdf");
    expect(response.status, "the fixture must reach the successful byte path").toBe(200);
    expect(response.headers.get("Content-Disposition")).toBe(
      `attachment; filename="O'Neil (1)*.pdf"; filename*=UTF-8''O%27Neil%20%281%29%2A.pdf`,
    );
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(response.headers.get("X-Content-Type-Options")).toBe(NOSNIFF);
  });

  it("encodes a name with percent and non-ASCII once, exactly", async () => {
    // A single encoding turns "+" into %2B too — "+" is not an RFC 5987 attr-char, so it must
    // not ride along literal.
    const { response, bytes } = await download("März+50%.txt");
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toContain("filename*=UTF-8''M%C3%A4rz%2B50%25.txt");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(response.headers.get("X-Content-Type-Options")).toBe(NOSNIFF);
  });

  it("a filename-less attachment stays the plain attachment name", async () => {
    const { response, bytes } = await download(null);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toBe(
      `attachment; filename="attachment"; filename*=UTF-8''attachment`,
    );
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(response.headers.get("X-Content-Type-Options")).toBe(NOSNIFF);
  });
});