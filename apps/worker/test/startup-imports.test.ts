import { expect, it, vi } from "vitest";

it.each([
  ["attach", async () => (await import("../src/start/attach.js")).attachSection],
  ["cycle tail", async () => (await import("../src/start/cycle-tail.js")).cycleTailSection],
  ["roster", async () => (await import("../src/start/roster.js")).rosterSection],
] as const)("loads %s without evaluating the worker entry point", async (_, load) => {
  vi.resetModules();
  vi.doMock("../src/index.js", () => {
    throw new Error("Startup sections must load independently of the worker");
  });
  try {
    expect(await load()).toBeTypeOf("function");
  } finally {
    vi.doUnmock("../src/index.js");
  }
});
