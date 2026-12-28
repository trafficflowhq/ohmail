/**
 * Opening a file the sender attached must hand its bytes to the page as the server sent them,
 * without a detour through base64 encoding and back, and without losing the answer's own words
 * (the type, the name and a rate-limit hint) on the way.
 */
import { describe, expect, it, vi } from "vitest";
import { HttpDoor } from "../src/shell/http-door";

const SCOPE = "p0123456789abcdef0123456789abcdef";

/** A door over one canned answer, as the viewer's quoted-name test stands one. */
function doorFor(res: Response): HttpDoor {
  const send = async () => res;
  const session = {
    profile: { id: "a", origin: "https://mail.example.test", accountId: "acct-1", apiBase: null },
    bearer: null, fetch: send, send, ownerKey: "o", standalone: false,
    verifyIdentity: async () => ({ kind: "verified" }), boundAccount: () => "acct-1",
    lifetime: new AbortController().signal, leave: () => {}, oldCopy: null,
  };
  return new HttpDoor({ live: () => ({ session: session as never, scope: SCOPE }), ready: () => true });
}

describe("a file's bytes open without encoding and decoding the whole file", () => {
  it("hands an answer's own bytes straight through, calling neither codec", async () => {
    const res = new Response(Uint8Array.from([0, 128, 255]), {
      status: 200,
      headers: { "content-type": "application/pdf", "content-disposition": 'attachment; filename="May.pdf"' },
    });
    const door = doorFor(res);
    const encode = vi.spyOn(globalThis, "btoa");
    const decode = vi.spyOn(globalThis, "atob");
    try {
      const got = await door.file(SCOPE, "att-1", new AbortController().signal);
      const encodes = encode.mock.calls.length;
      const decodes = decode.mock.calls.length;
      expect("refused" in got ? null : got.status).toBe(200);
      expect("refused" in got ? null : got.name).toBe("May.pdf");
      expect("refused" in got ? null : got.type).toBe("application/pdf");
      expect("refused" in got ? null : Uint8Array.from(got.bytes)).toEqual(Uint8Array.from([0, 128, 255]));
      expect(encodes).toBe(0);
      expect(decodes).toBe(0);
    } finally {
      encode.mockRestore();
      decode.mockRestore();
    }
  });

  it("keeps a rate-limit answer's bytes, its status and its retry hint", async () => {
    const res = new Response(Uint8Array.from([255, 0]), {
      status: 429,
      headers: { "content-type": "text/plain", "retry-after": "30" },
    });
    const got = await doorFor(res).file(SCOPE, "att-1", new AbortController().signal);
    expect("refused" in got ? null : got.status).toBe(429);
    expect("refused" in got ? null : got.retryAfter).toBe("30");
    expect("refused" in got ? null : Uint8Array.from(got.bytes)).toEqual(Uint8Array.from([255, 0]));
  });
});