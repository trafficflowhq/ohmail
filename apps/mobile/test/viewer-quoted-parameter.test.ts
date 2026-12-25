/**
 * A letter's file name, read through the shell's door. The server's Content-Disposition may carry a
 * name that itself looks like a parameter; the split into parameters must not be fooled by it, an
 * unrelated parameter must be ignored, and the encoded spelling must win over the plain fallback.
 */
import { describe, expect, it } from "vitest";

const SCOPE = "p0123456789abcdef0123456789abcdef";

/** The name the door gives a part, from the server's disposition alone. */
async function named(disposition: string | null): Promise<string | null> {
  const { HttpDoor } = await import("../src/shell/http-door");
  const send = async () => new Response(Uint8Array.from([1]), {
    status: 200, headers: { "content-type": "application/pdf", ...(disposition ? { "content-disposition": disposition } : {}) },
  });
  const session = {
    profile: { id: "a", origin: "https://mail.example.test", accountId: "acct-1", apiBase: null },
    bearer: null, fetch: send, send, ownerKey: "o", standalone: false,
    verifyIdentity: async () => ({ kind: "verified" }), boundAccount: () => "acct-1",
    lifetime: new AbortController().signal, leave: () => {}, oldCopy: null,
  };
  const door = new HttpDoor({ live: () => ({ session: session as never, scope: SCOPE }), ready: () => true });
  const got = await door.file(SCOPE, "att-1", new AbortController().signal);
  return "refused" in got ? null : got.name;
}

describe("a quoted attachment name kept intact in the viewer", () => {
  it("keeps a name that itself looks like a parameter, from the encoded spelling", async () => {
    const disposition =
      `attachment; filename="Memo; filename*=UTF-8''May.pdf"; ` +
      `filename*=UTF-8''Memo%3B%20filename%2A%3DUTF-8%27%27May.pdf`;
    expect(await named(disposition)).toBe(`Memo; filename*=UTF-8''May.pdf`);
  });

  it("ignores an unrelated parameter and takes the quoted name", async () => {
    expect(await named(`attachment; xfilename*=UTF-8''other.pdf; filename="June.pdf"`)).toBe("June.pdf");
  });

  it("decodes the encoded spelling ahead of the quoted fallback", async () => {
    expect(await named(`attachment; filename="Invoice M_rz.pdf"; filename*=UTF-8''Invoice%20M%C3%A4rz.pdf`)).toBe(
      "Invoice März.pdf",
    );
  });
});