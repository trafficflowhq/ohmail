import { describe, expect, it } from "vitest";
import { olderBodyVia } from "../src/session-body.js";

/**
 * The malformed transport envelope: an HTTP 200 whose JSON is an array, a flag or null is a
 * broken answer, never a blank letter. Settling it as an empty success ends the session's
 * access to the letter; rejecting reaches the door's `failed` phase, where Retry is real.
 */

const okWire = (payload: unknown) =>
  olderBodyVia(async () => new Response(JSON.stringify(payload), { status: 200 }));

describe("the malformed envelope — a rejection, never a settled blank", () => {
  it("an array answer rejects with an Error so the door can offer Retry", async () => {
    const wire = okWire([]);
    await expect(wire.body("m")).rejects.toBeInstanceOf(Error);
  });

  it("a boolean answer rejects the same way", async () => {
    const wire = okWire(false);
    await expect(wire.body("m")).rejects.toBeInstanceOf(Error);
  });

  it("null rejects with a fixed sentence carrying no payload detail", async () => {
    const wire = olderBodyVia(async () => new Response("null", { status: 200 }));
    await expect(wire.body("m")).rejects.toThrow(
      "the mail engine's stored-body answer is not an object",
    );
  });

  it("HTML alone resolves with kind ok and those exact two fields kept", async () => {
    const wire = okWire({ text: "", html: "<p>yes</p>" });
    const outcome = await wire.body("m");
    expect(outcome).toMatchObject({ kind: "ok", text: "", html: "<p>yes</p>" });
    expect("text" in outcome && "html" in outcome).toBe(true);
  });
});