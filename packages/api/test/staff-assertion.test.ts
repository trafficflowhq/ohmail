import { generateKeyPairSync, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import {
  mintStaffAssertion, newJti, requestDigest, sha256Hex, STAFF_ASSERTION_ISSUER, STAFF_ASSERTION_READ_TTL_SECONDS,
  verifyStaffAssertion,
} from "../src/staff-assertion.js";

/** What the API signs for another program is what that program's reference verifier admits, and only for that request. */
it("a minted staff assertion verifies for its one request, and for nothing else", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const other = generateKeyPairSync("ed25519").publicKey;
  const now = 1_800_000_000;
  const request = { method: "GET", pathWithQuery: "/accounts?page=2", bodySha256: sha256Hex("") };
  const claims = {
    v: 1 as const, iss: STAFF_ASSERTION_ISSUER, aud: "ledger", sub: randomUUID(), sid: randomUUID(), label: "mara@staff.example",
    roles: ["support"], tier: 1 as const, rid: "r-1", iat: now, exp: now + STAFF_ASSERTION_READ_TTL_SECONDS, jti: newJti(),
    req: requestDigest(request.method, request.pathWithQuery, request.bodySha256),
  };
  const token = mintStaffAssertion(claims, { kid: "k1", privateKey });
  const verdict = (over = {}, key = publicKey, presented = token) =>
    verifyStaffAssertion(presented, new Map([["k1", key]]), { aud: "ledger", now, ...request, ...over });

  expect(verdict()).toEqual({ ok: true, claims, kid: "k1" });
  expect(verdict({ pathWithQuery: "/accounts?page=3" })).toMatchObject({ ok: false, why: "request" });
  expect(verdict({ aud: "another" })).toMatchObject({ ok: false, why: "audience" });
  expect(verdict({ now: claims.exp })).toMatchObject({ ok: false, why: "expired" });
  expect(verdict({}, other)).toMatchObject({ ok: false, why: "signature" });
  const [version, kid, , signature] = token.split(".");
  const raised = Buffer.from(JSON.stringify({ ...claims, tier: 2 })).toString("base64url");
  expect(verdict({}, publicKey, [version, kid, raised, signature].join("."))).toMatchObject({ ok: false, why: "signature" });
});
