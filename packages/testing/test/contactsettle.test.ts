import { describe, expect, it } from "vitest";
import { OhmailEngine, type ServerAddressOpts } from "@ohmail/client-engine";
import { DEMO_NOW, FixturesAdapter } from "@ohmail/testing/adapter";

/**
 * An address search never rejects, whatever the transport does: a call that throws before returning a
 * promise settles as a failed outcome, concurrent callers join the one request, and a server that
 * refuses `to` by name is still asked `from` once, even when the refusal is thrown synchronously.
 */
describe("a contact search that throws at once", () => {
  it("a synchronous throw settles both waiters as failed once, and the next pass asks again", async () => {
    const seen: (string | null)[] = [];
    let first = true;
    const engine = new OhmailEngine({
      adapter: new FixturesAdapter(),
      now: () => DEMO_NOW,
      serverAddressSearch: (_address: string, opts: ServerAddressOpts) => {
        seen.push(opts.direction ?? null);
        if (first) {
          first = false;
          throw new Error("down");
        }
        return Promise.resolve({ items: [], total: 0, direction: "to" as const });
      },
    });
    const [one, two] = await Promise.all([
      engine.searchAddressServer("x@acme.test", { direction: "to" }),
      engine.searchAddressServer("x@acme.test", { direction: "to" }),
    ]);
    expect(one).toMatchObject({ state: "failed", error: "down", errorClass: "Error" });
    expect(two).toEqual(one);
    // Both waiters joined the one request: the transport ran a single time.
    expect(seen).toEqual(["to"]);
    // The pass settled and the key is free again: repeat asks, and this time it is answered.
    expect(await engine.searchAddressServer("x@acme.test", { direction: "to" })).toMatchObject({
      state: "ready",
      direction: "to",
    });
    expect(seen).toEqual(["to", "to"]);
  });

  it("a synchronous legacy refusal still falls back to from, once", async () => {
    const seen: (string | null)[] = [];
    let refuse = true;
    const engine = new OhmailEngine({
      adapter: new FixturesAdapter(),
      now: () => DEMO_NOW,
      serverAddressSearch: (_address: string, opts: ServerAddressOpts) => {
        const direction = opts.direction ?? null;
        seen.push(direction);
        if (refuse && direction === "to") {
          refuse = false;
          throw Object.assign(new Error("old"), { code: "search_direction_unsupported" });
        }
        return Promise.resolve({ items: [], total: 0, direction: "from" as const });
      },
    });
    const out = await engine.searchAddressServer("x@acme.test", { direction: "to" });
    expect(out).toMatchObject({ state: "ready", direction: "from" });
    expect(seen).toEqual(["to", "from"]);
  });

  it("CONTROL: a rejected promise that is not the refusal fails after one ask", async () => {
    const seen: (string | null)[] = [];
    const engine = new OhmailEngine({
      adapter: new FixturesAdapter(),
      now: () => DEMO_NOW,
      serverAddressSearch: async (_address: string, opts: ServerAddressOpts) => {
        seen.push(opts.direction ?? null);
        throw new Error("down");
      },
    });
    const out = await engine.searchAddressServer("x@acme.test", { direction: "to" });
    expect(out).toMatchObject({ state: "failed", error: "down" });
    expect(seen).toEqual(["to"]);
  });
});
