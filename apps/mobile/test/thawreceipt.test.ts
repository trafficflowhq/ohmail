import { afterEach, describe, expect, it, vi } from "vitest";
import { resetUpdateAnswerForTests, updateAnswer, withUpdateAnswer } from "../src/net/update-answer";

const ORIGIN = "https://mail.example.test";

const respond = (status: number, text: string): Response =>
  new Response(text, { status, headers: { "content-type": "application/json" } });

/** A transport whose first answer is a 503/426 with a body that arrives late; the rest are 200. */
function slowThenOk(body: string, status: number) {
  let signalStarted!: () => void;
  const started = new Promise<void>((r) => { signalStarted = r; });
  let releaseBody!: (text: string) => void;
  const bodyGate = new Promise<string>((r) => { releaseBody = r; });
  const slow = new Response("", { status, headers: { "content-type": "application/json" } });
  vi.spyOn(slow, "text").mockImplementation(() => { signalStarted(); return bodyGate; });
  let calls = 0;
  const inner = async (): Promise<Response> => (calls++ === 0 ? slow : respond(200, "{}"));
  return { wrapped: withUpdateAnswer(inner, ORIGIN), started, releaseBody, body };
}

afterEach(() => { resetUpdateAnswerForTests(); });

describe("a slow update notice that finishes after recovery", () => {
  it("a 503 server_updating body read after the server's 2xx raises nothing", async () => {
    const t = slowThenOk(JSON.stringify({ error: { code: "server_updating" } }), 503);
    const pending = t.wrapped(`${ORIGIN}/sync`);
    await t.started;
    const ok = await t.wrapped(`${ORIGIN}/sync`);
    expect(ok.status).toBe(200);
    t.releaseBody(t.body);
    const res = await pending;
    expect(res.status).toBe(503);
    expect(await res.text()).toBe(t.body);
    expect(updateAnswer(), "the late body put the card back after recovery").toBeNull();
  });

  it("a 426 client_too_old still raises after the same recovery: \"too old\" keeps precedence", async () => {
    const t = slowThenOk(JSON.stringify({ error: { code: "client_too_old" } }), 426);
    const pending = t.wrapped(`${ORIGIN}/sync`);
    await t.started;
    const ok = await t.wrapped(`${ORIGIN}/sync`);
    expect(ok.status).toBe(200);
    t.releaseBody(t.body);
    const res = await pending;
    expect(res.status).toBe(426);
    expect(await res.text()).toBe(t.body);
    expect(updateAnswer()?.answer).toBe("tooOld");
  });
});