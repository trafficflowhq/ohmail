/**
 * A server that separates a direct response status with tabs keeps its page cut:
 * `HTTP/1.1\t507\tInsufficient Storage` reads as 507 and the token after it survives. A busy or truncated
 * status stays unreadable, so the delay the server named is kept for the whole answer.
 */
import { describe, expect, it } from "vitest";
import { readMultistatus } from "../src/caldav/multistatus.js";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const dav = (inner: string): string =>
  `<?xml version="1.0" encoding="utf-8"?><multistatus xmlns="DAV:">${inner}</multistatus>`;
const cut = (href: string, status: string): string =>
  dav(`<response><href>${href}</href><status>${status}</status></response><sync-token>p2</sync-token>`);

describe("a direct response status the server separates with tabs", () => {
  it("a page cut on the collection itself reads as 507 and keeps the token", () => {
    const result = readMultistatus(
      bytes(cut("/c/", "HTTP/1.1\t507\tInsufficient Storage")),
      undefined,
      "inventory",
    );
    expect(result.ok, result.ok ? "" : `not read: ${result.reason}`).toBe(true);
    if (!result.ok) return;
    expect(result.value.responses[0]!.status).toBe(507);
    expect(result.value.syncToken).toBe("p2");
  });

  it("a busy status with tabs stays unreadable, so the answer is asked for again as a whole", () => {
    const result = readMultistatus(bytes(cut("/c/", "HTTP/2 503\tBusy")), undefined, "inventory");
    expect(result.ok).toBe(false);
  });

  it("a truncated status stays unreadable, even with tabs", () => {
    const result = readMultistatus(bytes(cut("/c/", "HTTP/1.1\t50")), undefined, "inventory");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("unreadable");
  });
});
