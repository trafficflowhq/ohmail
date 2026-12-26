import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { phoneChangeWait } from "../../src/session/change-wait.js";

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

const brokenGreetings: [string, unknown][] = [
  ["a null body", null],
  ["features as a list", { features: [] }],
  ["syncWait as text", { features: { syncWait: "true" } }],
];

for (const [label, greeting] of brokenGreetings) {
  it(`asks again when the first greeting is broken (${label})`, async () => {
    const paths: string[] = [];
    let hellos = 0;
    const send = vi.fn(async (path: string) => {
      paths.push(path);
      if (path !== "/hello") return Response.json({ seq: "2" });
      hellos += 1;
      return Response.json(hellos === 1 ? greeting : { features: { syncWait: true } });
    });
    const make = phoneChangeWait(send);
    const streams: { close: () => void; readyState: number }[] = [];
    try {
      const first = make();
      if (first) streams.push(first);
      await vi.advanceTimersByTimeAsync(1);
      expect(first?.readyState).toBe(2);
      const second = make();
      if (second) streams.push(second);
      expect(second).not.toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(second?.readyState).toBe(1);
      expect(paths).toEqual(["/hello", "/hello", "/events"]);
    } finally {
      for (const stream of streams) stream.close();
    }
  });
}

const olderServers: [string, unknown][] = [
  ["a stated false", { features: { syncWait: false } }],
  ["no list at all", {}],
];

it.each(olderServers)("takes %s as unsupported and asks no more", async (_label, greeting) => {
  const paths: string[] = [];
  const send = vi.fn(async (path: string) => {
    paths.push(path);
    return Response.json(greeting);
  });
  const make = phoneChangeWait(send);
  const stream = make();
  try {
    await vi.advanceTimersByTimeAsync(1);
    expect(stream?.readyState).toBe(2);
    expect(make()).toBeNull();
    expect(paths).toEqual(["/hello"]);
  } finally {
    stream?.close();
  }
});
