import { expect, it, vi } from "vitest";
import { startReports } from "../src/session/report-events.js";

const info = { app: "ohmail", surface: "web", os: "linux", version: "2.1.35", lang: "en" } as const;
it("never imports or posts before the list or without both gates on old and new servers", async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 204 }));
  for (const [usable, offered, agreed] of [
    [false, true, true],
    [true, false, true],
    [true, true, false],
    [true, true, undefined],
    [true, undefined, undefined],
  ] as const) {
    const stop = await startReports({ usable, offered, agreed, info, fetch });
    stop();
  }
  expect(fetch).not.toHaveBeenCalled();
});
it("coalesces in memory, drops failed batches and stops on withdrawal", async () => {
  vi.useFakeTimers();
  try {
    const fetch = vi.fn(async (_path: string, _init: RequestInit) => new Response(null, { status: 204 }));
    const stop = await startReports({ usable: true, offered: true, agreed: true, info, fetch });
    const { reportError } = await import("../src/session/report-events.js");
    for (let i = 0; i < 70; i++) reportError(new TypeError("private"));
    await vi.advanceTimersByTimeAsync(85000);
    expect(fetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetch.mock.calls[0]![1].body));
    expect(body.events).toEqual([
      expect.objectContaining({ k: "start", n: 1 }),
      expect.objectContaining({ c: "TypeError", n: 50 }),
    ]);
    expect(JSON.stringify(body)).not.toContain("private");
    fetch.mockResolvedValueOnce(new Response(null, { status: 403 }));
    reportError(new Error());
    await vi.advanceTimersByTimeAsync(85000);
    reportError(new Error());
    await vi.advanceTimersByTimeAsync(85000);
    stop();
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("imports the sender only with a usable list, a capability and live agreement", async () => {
  const load = vi.fn(async () => ({ sendReports: () => () => {} }));
  const fetch = vi.fn();
  const open = { usable: true, offered: true, agreed: true, info, fetch };
  for (const closed of [{ usable: false }, { agreed: false }, { offered: false }]) {
    const stop = await startReports({ ...open, ...closed }, load);
    stop();
  }
  expect(load).not.toHaveBeenCalled();
  const stop = await startReports(open, load);
  stop();
  expect(load).toHaveBeenCalledTimes(1);
});

it("counts a recovered store failure once alongside the first usable list", async () => {
  vi.useFakeTimers();
  try {
    const fetch = vi.fn(async (_path: string, _init: RequestInit) => new Response(null, { status: 204 }));
    const stop = await startReports({
      usable: true,
      offered: true,
      agreed: true,
      info,
      fetch,
      storeFailed: true,
      duration: 400,
    });
    await vi.advanceTimersByTimeAsync(85000);
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body)).events).toEqual([
      { k: "start", c: "cold", s: "other", t: "lt500", n: 1 },
      { k: "start_failed", c: "store", s: "other", n: 1 },
    ]);
    stop();
  } finally {
    vi.useRealTimers();
  }
});

it("maps the engine's verbs and drops unknown actions", async () => {
  vi.useFakeTimers();
  try {
    const fetch = vi.fn(async (_path: string, _init: RequestInit) => new Response(null, { status: 204 }));
    const stop = await startReports({ usable: true, offered: true, agreed: true, info, fetch });
    const { reportAction } = await import("../src/session/report-events.js");
    for (const action of ["mail_send", "message_delete", "draft_resolve", "move", "private"])
      reportAction(action);
    await vi.advanceTimersByTimeAsync(85000);
    expect(
      JSON.parse(String(fetch.mock.calls[0]![1].body)).events.map((event: { c: string }) => event.c),
    ).toEqual(["cold", "send", "trash", "draft_conflict", "move"]);
    stop();
  } finally {
    vi.useRealTimers();
  }
});

function fakeView() {
  const listeners = new Map<string, (e: { message: string; error?: unknown }) => void>();
  const view = {
    addEventListener: (name: string, fn: (e: { message: string; error?: unknown }) => void) =>
      listeners.set(name, fn),
    removeEventListener: (name: string) => {
      listeners.delete(name);
    },
    document: {
      hidden: false,
      visibilityState: "visible",
      addEventListener: () => {},
      removeEventListener: () => {},
      querySelector: () => null,
    },
  };
  return {
    view: view as unknown as Window,
    fire: (e: { message: string; error?: unknown }) => listeners.get("error")?.(e),
  };
}

it("leaves out the browser's resize notice and counts the rest it reports", async () => {
  vi.useFakeTimers();
  try {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    const { view, fire } = fakeView();
    const stop = await startReports({ usable: true, offered: true, agreed: true, info, fetch, view });
    fire({ message: "ResizeObserver loop completed with undelivered notifications." });
    fire({ message: "ResizeObserver loop limit exceeded" });
    await vi.advanceTimersByTimeAsync(85000);
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body)).events.map((e: { c: string }) => e.c)).toEqual([
      "cold",
    ]);
    fire({ message: "ResizeObserver loop failed in the list" });
    await vi.advanceTimersByTimeAsync(85000);
    expect(JSON.parse(String(fetch.mock.calls[1]![1].body)).events.map((e: { c: string }) => e.c)).toEqual([
      "other",
    ]);
    stop();
  } finally {
    vi.useRealTimers();
  }
});

it("names a rejected fault by its kind", async () => {
  vi.useFakeTimers();
  try {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    const stop = await startReports({ usable: true, offered: true, agreed: true, info, fetch });
    const { reportError } = await import("../src/session/report-events.js");
    class FailedImport extends Error {
      constructor() {
        super();
        this.name = "ViewLoadFailed";
      }
    }
    class OwnFault extends Error {}
    reportError(new TypeError("private"));
    reportError(new FailedImport());
    reportError(new OwnFault());
    reportError(new DOMException("private", "InvalidStateError"));
    await vi.advanceTimersByTimeAsync(85000);
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body)).events).toEqual([
      expect.objectContaining({ k: "start", n: 1 }),
      expect.objectContaining({ c: "TypeError", n: 1 }),
      expect.objectContaining({ c: "ChunkLoadError", n: 1 }),
      // A class of one's own and a DOM exception outside the list alike count as Error, and
      // matching reports coalesce into one event with a count.
      expect.objectContaining({ c: "Error", n: 2 }),
    ]);
    stop();
  } finally {
    vi.useRealTimers();
  }
});

it("counts a fault whose code says network as a network error", async () => {
  vi.useFakeTimers();
  try {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    const stop = await startReports({ usable: true, offered: true, agreed: true, info, fetch });
    const { reportError } = await import("../src/session/report-events.js");
    class RefusedNetwork extends Error {
      readonly code = "network";
      constructor() {
        super();
        this.name = "MutationRejectedError";
      }
    }
    reportError(new RefusedNetwork("private"));
    await vi.advanceTimersByTimeAsync(85000);
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body)).events.map((e: { c: string }) => e.c)).toEqual([
      "cold",
      "NetworkError",
    ]);
    stop();
  } finally {
    vi.useRealTimers();
  }
});

it("counts what is no error object, or throws when read, as other", async () => {
  vi.useFakeTimers();
  try {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    const stop = await startReports({ usable: true, offered: true, agreed: true, info, fetch });
    const { reportError } = await import("../src/session/report-events.js");
    const awkward = new Error("private");
    Object.defineProperty(awkward, "name", {
      get() {
        throw new TypeError("private");
      },
    });
    reportError("private");
    reportError(undefined);
    reportError(awkward);
    await vi.advanceTimersByTimeAsync(85000);
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body)).events.map((e: { c: string }) => e.c)).toEqual([
      "cold",
      "other",
    ]);
    stop();
  } finally {
    vi.useRealTimers();
  }
});

it("adds jitter above the server window and leaves at least fifteen seconds of headroom", async () => {
  vi.useFakeTimers();
  const random = vi.spyOn(Math, "random");
  try {
    for (const jitter of [0, 0.5, 0.99]) {
      random.mockReturnValue(jitter);
      const fetch = vi.fn(async () => new Response(null, { status: 204 }));
      const stop = await startReports({ usable: true, offered: true, agreed: true, info, fetch });
      try {
        await vi.advanceTimersByTimeAsync(75000 + jitter * 10000 - 1);
        expect(fetch).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(fetch).toHaveBeenCalledTimes(1);
      } finally {
        stop();
      }
    }
  } finally {
    random.mockRestore();
    vi.useRealTimers();
  }
});
