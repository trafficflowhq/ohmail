import { describe, expect, it, vi } from "vitest";
import type { ApiDeps } from "../src/deps.js";
import { attachmentRoutes } from "../src/routes/attachments.js";

/**
 * THE ONE-ATTACHMENT RESPONSE, BUILT FROM THE FETCHED VIEW WITHOUT A SECOND COPY. The response
 * takes its own snapshot of the bytes when it is constructed, so a standalone copy made in front
 * of the constructor only doubles the work for a large attachment. Pinned here: the constructor
 * sees a `Uint8Array` view sharing the source buffer at the view's offset and length, and the
 * answer still carries exactly those bytes and headers afterwards.
 */

const h = vi.hoisted(() => ({ fetchBytes: vi.fn() }));

vi.mock("../src/routes/shared.js", () => ({ attachments: () => ({ fetchBytes: h.fetchBytes }) }));
vi.mock("../src/context.js", () => ({ serviceContext: () => ({}) }));
vi.mock("../src/attachments-adapter.js", () => ({ makeOpenAdapter: () => ({}) }));

/** [offset, length] draws over the five bytes below, one of them empty. */
const DRAWS: readonly (readonly [number, number])[] = [[1, 3], [0, 5], [2, 0]];

/** Run the route with a `Response` subclass that captures what the constructor receives. */
async function callRoute(): Promise<{ res: Response; seen: unknown[]; copies: number }> {
  const real = Response;
  const seen: unknown[] = [];
  class Capturing extends real {
    constructor(body: BodyInit | null, init?: ResponseInit) {
      seen.push(body);
      super(body, init);
    }
  }
  vi.stubGlobal("Response", Capturing);
  try {
    const route = attachmentRoutes.find((r) => r.method === "GET" && r.pattern === "/attachments/:id")!;
    const deps = {} as ApiDeps;
    const res = await route.handler(new Request("http://localhost/attachments/part"), deps, { id: "part" });
    // An explicit copy counts at the constructor boundary: a standalone ArrayBuffer as the body.
    const copies = seen.filter((b) => b instanceof ArrayBuffer).length;
    return { res, seen, copies };
  } finally {
    vi.unstubAllGlobals();
  }
}

describe("GET /attachments/:id hands its bytes to Response as a bounded view", () => {
  it.each(DRAWS)("offset %i length %i — the constructor sees a view of the source buffer", async (offset: number, length: number) => {
    const source = Uint8Array.of(90, 1, 2, 3, 91);
    const expected = Uint8Array.from(source.subarray(offset, offset + length));
    h.fetchBytes.mockResolvedValue({
      contentType: "application/octet-stream", filename: "a.bin", body: source.subarray(offset, offset + length),
    });
    const { seen, copies } = await callRoute();
    expect(seen).toHaveLength(1);
    const body = seen[0] as Uint8Array;
    expect(body).toBeInstanceOf(Uint8Array);
    expect(body.buffer).toBe(source.buffer);
    expect(body.byteOffset).toBe(offset);
    expect(body.byteLength).toBe(length);
    expect(copies).toBe(0);
    expect(Array.from(body)).toEqual(Array.from(expected));
  });

  it.each(DRAWS)("offset %i length %i — after the source is zeroed the answer keeps its snapshot", async (offset: number, length: number) => {
    const source = Uint8Array.of(90, 1, 2, 3, 91);
    const expected = Uint8Array.from(source.subarray(offset, offset + length));
    h.fetchBytes.mockResolvedValue({
      contentType: "application/octet-stream", filename: "a.bin", body: source.subarray(offset, offset + length),
    });
    const { res } = await callRoute();
    source.fill(0);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(expected);
    expect(res.headers.get("Content-Length")).toBe(String(length));
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});