// @services: none — a server of its own on a free port
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  makeS3StagingStorage,
  makeSupabaseStagingStorage,
  STORAGE_LIMITS,
  type AttachmentStagingStorage,
} from "../src/attachment-staging.js";
import { fixturePassword } from "../../../test/support/fixture-credentials.js";

/** A file store that takes the connection and then says nothing, or stops half way, ends the call in time. */
const LIMITS = { askMs: 200, bytesMs: 1500 };
const servers: Server[] = [];

async function serve(answer: RequestListener): Promise<string> {
  const server = createServer(answer);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

const stores: Array<[string, (url: string) => AttachmentStagingStorage]> = [
  ["hosted", (url) => makeSupabaseStagingStorage({ url, serviceKey: fixturePassword("store"), bucket: "staging" }, fetch, LIMITS)],
  [
    "s3",
    (endpoint) =>
      makeS3StagingStorage(
        { endpoint, region: "us-east-1", accessKeyId: "AKIDEXAMPLE", secretAccessKey: fixturePassword("store"), bucket: "staging" },
        fetch,
        LIMITS,
      ),
  ],
];
const calls: Array<[string, number, (store: AttachmentStagingStorage) => Promise<unknown>]> = [
  ["download", LIMITS.bytesMs, (store) => store.download("a/b", { maxBytes: 100 })],
  ["put", LIMITS.bytesMs, (store) => store.put!("a/b", new Uint8Array(10))],
  ["list", LIMITS.askMs, (store) => store.list!(null, 10)],
  ["remove", LIMITS.askMs, (store) => store.remove(["a/b"])],
];

describe.each(stores)("the %s file store", (kind, open) => {
  it.each(calls)("%s ends when the store never answers", async (_name, limit, call) => {
    const store = open(await serve(() => undefined));
    const from = performance.now();
    await expect(call(store)).rejects.toMatchObject({ name: "TimeoutError" });
    const took = performance.now() - from;
    expect(took).toBeGreaterThan(limit * 0.9);
    if (limit === LIMITS.askMs) expect(took, "a question waited as long as a file").toBeLessThan(LIMITS.bytesMs * 0.9);
  });

  it("a file that stops half way ends as well", async () => {
    const url = await serve((_req, res) => {
      res.writeHead(200, { "content-length": "100" });
      res.write(new Uint8Array(50));
    });
    await expect(open(url).download("a/b", { maxBytes: 100 })).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("a slow answer inside the limit is taken whole", async () => {
    const url = await serve((_req, res) => {
      res.writeHead(200, { "content-length": "100" });
      res.write(new Uint8Array(50));
      setTimeout(() => res.end(new Uint8Array(50)), 150);
    });
    expect((await open(url).download("a/b", { maxBytes: 100 })).byteLength).toBe(100);
  });

  if (kind === "hosted")
    it("signing an upload ends too: a person waits for it", async () => {
      const store = open(await serve(() => undefined));
      const from = performance.now();
      await expect(store.signUpload("a/b", "text/plain")).rejects.toMatchObject({ name: "TimeoutError" });
      expect(performance.now() - from).toBeLessThan(LIMITS.bytesMs * 0.9);
    });
});

it("gives a question half a minute and a file's bytes two", () => {
  expect(STORAGE_LIMITS).toEqual({ askMs: 30_000, bytesMs: 120_000 });
});
