/**
 * A server that cuts the connection after sending its Retry-After error head: the status and the
 * header already arrived, so the pause the server asked for must survive the reset. No sockets.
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

/** A port whose answer head arrives whole, then the connection resets partway through the body. */
function portFor(status: number) {
  const request = async (_url: string, _opts: PinnedRequestOptions): Promise<PinnedResponse> => {
    const broken = Readable.from(
      (async function* () {
        yield Buffer.from("part");
        throw Object.assign(new Error("reset"), { code: "ECONNRESET" });
      })(),
    );
    const stream = broken as unknown as IncomingMessage;
    return { status, headers: { "retry-after": "120" }, stream };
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

async function ask(port: ReturnType<typeof portFor>) {
  return port.request("https://feeds.example.test/", {
    method: "GET",
    headers: {},
    body: null,
    auth: null,
    validators: null,
    signal: new AbortController().signal,
  });
}

describe("a pause kept when the connection drops during the error page", () => {
  for (const status of [429, 503, 509]) {
    it(`keeps the ${status} status and its wait despite the reset`, async () => {
      const answer = await ask(portFor(status));
      expect(answer.arrived).toBe(true);
      if (!answer.arrived) return;
      expect(answer.status).toBe(status);
      expect(answer.body.byteLength).toBe(0);
      expect(retryAfterMs(answer, clock)).toBe(120_000);
    });
  }

  it("still fails a cut answer with no pause to keep", async () => {
    const answer = await ask(portFor(200));
    expect(answer.arrived).toBe(false);
    if (answer.arrived) return;
    expect(answer.reason).toBe("connection_failed");
  });
});
