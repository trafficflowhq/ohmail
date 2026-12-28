import { describe, expect, it } from "vitest";
import { HttpAdapter } from "../src/adapters/http-adapter.js";

/**
 * A proxy in front of the API answers a body read with an empty refusal: the JSON literal
 * `null`, or an envelope whose `error` is null. Neither names a message, so the old reader
 * dereferenced the absent error and threw a TypeError — no status, no code, no retry flag, and
 * a surface that could only say something failed. The status is known either way; say it.
 */

function adapterAnswering(body: string): HttpAdapter {
  return new HttpAdapter({
    baseUrl: "/api",
    // A fresh Response per call: the body stream is read once.
    fetch: async () => new Response(body, { status: 502 }),
  });
}

describe("a body refusal that names nothing", () => {
  it("keeps the status and the retry flag when the body is the JSON literal null", async () => {
    const caught = await adapterAnswering("null").fetchBody("m").then(
      () => null,
      (error: unknown) => error as { message: string; status: number | null; code: string | null; retryable: boolean },
    );
    expect(caught).toMatchObject({ message: "HTTP 502", status: 502, code: null, retryable: true });
  });

  it("keeps the status and the retry flag when the envelope's error is null", async () => {
    const caught = await adapterAnswering('{"error":null}').fetchBody("m").then(
      () => null,
      (error: unknown) => error as { message: string; status: number | null; code: string | null; retryable: boolean },
    );
    expect(caught).toMatchObject({ message: "HTTP 502", status: 502, code: null, retryable: true });
  });

  it("still lets a server's own words rule when they are there", async () => {
    const caught = await adapterAnswering(
      '{"error":{"message":"Wait","code":"busy","retryable":false}}',
    ).fetchBody("m").then(
      () => null,
      (error: unknown) => error as { message: string; status: number | null; code: string | null; retryable: boolean },
    );
    expect(caught).toMatchObject({ message: "Wait", status: 502, code: "busy", retryable: false });
  });
});