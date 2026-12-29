import { describe, expect, it, vi } from "vitest";
import { HttpAdapter } from "../src/adapters/http-adapter.js";
import { askFaultOf, Reasks } from "../src/attachment-reask.js";

/**
 * A SERVER THAT ENDS A JSON ANSWER EARLY IS THE WIRE'S FAILURE, not a broken read: a list cut off after its first
 * item retries through the ordinary re-ask path, and the byte read keeps its exact handling.
 */

const CUT = '{"items":[{"id":"a","filename":"invoice.pdf"}';

function adapterOver(...answers: string[]): HttpAdapter {
  let call = 0;
  return new HttpAdapter({ baseUrl: "https://api.test", fetch: async () => {
    const next = answers[call] ?? "";
    call += 1;
    return new Response(next, { status: 200, headers: { "content-type": "application/json" } });
  } });
}

describe("a file list the server ends halfway through", () => {
  it("is the wire's failure, retried by the re-ask path, and the next read gives the whole item", async () => {
    const adapter = adapterOver(CUT, `${CUT}]}`);
    const reasks = new Reasks(() => 0);
    let first: unknown = null;
    let second: unknown = null;
    try { first = await adapter.listAttachments("m"); } catch (err) { first = askFaultOf(err); }
    expect(first).toMatchObject({ code: "network", retryable: true });
    const again = vi.fn(async () => { second = await adapter.listAttachments("m"); });
    expect(reasks.failed("m", first as ReturnType<typeof askFaultOf>, () => { void again(); })).toBe(true);
    reasks.answered();
    await new Promise((done) => setImmediate(done));
    expect(again).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject([{ id: "a", filename: "invoice.pdf" }]);
  });

  it("leaves a list that answers complete as it is", async () => {
    const adapter = adapterOver('{"items":[]}');
    await expect(adapter.listAttachments("m")).resolves.toEqual([]);
  });
});