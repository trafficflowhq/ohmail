/**
 * A calendar server and a proxy in front of it may each add their own Retry-After line. The
 * transport keeps such duplicates apart; the answer must hand both to the reader under the one
 * name, and the shared wait reading must then pick the longest delay. No sockets anywhere.
 */
import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import type { HostResolver, PinnedRequestOptions, PinnedResponse } from "@trafficflow/core/net";
import { describe, expect, it } from "vitest";
import { guardedRequest } from "../src/request/guarded.js";
import { retryAfterMs } from "../src/request/index.js";

const PUBLIC = "203.0.114.1";
const LIMITS = { connectMs: 2_000, totalMs: 4_000, maxRedirects: 5, maxBodyBytes: 64 * 1024 };
const clock = { now: () => Date.parse("2026-11-14T08:00:00Z") };
const resolver: HostResolver = {
  async resolve() {
    return [PUBLIC];
  },
};

/** A request port that dials nothing: it answers with the given answer lines and body. */
function portFor(headers: Record<string, string>, split: Record<string, string[]> | null) {
  const request = async (_url: string, _opts: PinnedRequestOptions): Promise<PinnedResponse> => {
    const plain = Readable.from([Buffer.from("wait")]);
    if (split !== null) Object.assign(plain, { headersDistinct: split });
    const stream = plain as unknown as IncomingMessage;
    return { status: 429, headers, stream };
  };
  return guardedRequest({
    writes: false,
    resolver,
    request,
    policy: { kind: "cloud" },
    limits: LIMITS,
    hosts: null,
  });
}

describe("a pause asked for on separate Retry-After lines", () => {
  it("hands both lines to the reader and waits for the longer one", async () => {
    const port = portFor(
      { "retry-after": "5", etag: "one" },
      { "retry-after": ["5", "120"], etag: ["one", "two"] },
    );
    const answer = await port.request("https://feeds.example.test/", {
      method: "GET",
      headers: {},
      body: null,
      auth: null,
      validators: null,
      signal: new AbortController().signal,
    });
    expect(answer.arrived).toBe(true);
    if (!answer.arrived) return;
    expect(answer.header("Retry-After")).toBe("5, 120");
    expect(retryAfterMs(answer, clock)).toBe(120_000);
    expect(answer.header("ETag")).toBe("one");
  });

  it("reads a whole date among the lines", async () => {
    const port = portFor(
      { "retry-after": "5", etag: "one" },
      { "retry-after": ["5", "Sat, 14 Nov 2026 08:05:00 GMT"], etag: ["one", "two"] },
    );
    const answer = await port.request("https://feeds.example.test/", {
      method: "GET",
      headers: {},
      body: null,
      auth: null,
      validators: null,
      signal: new AbortController().signal,
    });
    expect(answer.arrived).toBe(true);
    if (!answer.arrived) return;
    expect(retryAfterMs(answer, clock)).toBe(300_000);
  });

  it("keeps a single line as it is, with no split to consult", async () => {
    const port = portFor({ "retry-after": "120", etag: "one" }, null);
    const answer = await port.request("https://feeds.example.test/", {
      method: "GET",
      headers: {},
      body: null,
      auth: null,
      validators: null,
      signal: new AbortController().signal,
    });
    expect(answer.arrived).toBe(true);
    if (!answer.arrived) return;
    expect(retryAfterMs(answer, clock)).toBe(120_000);
  });
});
