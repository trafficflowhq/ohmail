import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { changeWait } from "../../src/session/change-wait.js";

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "setImmediate",
      "clearImmediate",
      "Date",
      "performance",
    ],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

it("keeps a json wait open when the content type carries mixed case", async () => {
  const opened = vi.fn();
  const failed = vi.fn();
  const stream = changeWait(
    async () =>
      new Response(JSON.stringify({ seq: "1" }), {
        status: 200,
        headers: { "content-type": "Application/JSON; charset=utf-8" },
      }),
  );
  stream.addEventListener("open", opened);
  stream.addEventListener("error", failed);
  await vi.advanceTimersByTimeAsync(1);
  expect(stream.readyState).toBe(1);
  expect(opened).toHaveBeenCalledOnce();
  expect(failed).not.toHaveBeenCalled();
  stream.close();
});

it("refuses a text answer even when its bytes look like json", async () => {
  const opened = vi.fn();
  const failed = vi.fn();
  const stream = changeWait(
    async () =>
      new Response(JSON.stringify({ seq: "1" }), {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
  );
  stream.addEventListener("open", opened);
  stream.addEventListener("error", failed);
  await vi.advanceTimersByTimeAsync(1);
  expect(opened).not.toHaveBeenCalled();
  expect(failed).toHaveBeenCalledOnce();
  expect(stream.readyState).toBe(2);
  stream.close();
});
