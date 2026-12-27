/**
 * A reminder whose event id carries a dot must reach the window's opening callback, the way the
 * engine's idOf accepts it. Dispatched through the shell's own listen channel, stubbed: no real shell.
 */
import { afterEach, expect, test, vi } from "vitest";
import { watchNoticeOpening } from "../src/native.js";

afterEach(() => vi.unstubAllGlobals());

function armShell(): { spy: ReturnType<typeof vi.fn>; fire: (payload: unknown) => void } {
  const spy = vi.fn();
  let captured: ((payload: unknown) => void) | null = null;
  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: vi.fn(() => Promise.resolve(1)),
    transformCallback: (callback: (payload: unknown) => void) => { captured = callback; return 1; },
  });
  return { spy, fire: (payload: unknown) => captured?.(payload) };
}

test("a dotted event id opens the reminder with its start", () => {
  const { spy, fire } = armShell();
  const release = watchNoticeOpening(spy);
  try {
    fire({ payload: { document: 1, session: 2, scope: "owner", event: "team.42", startMs: 1_800_000_000_000 } });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({
      document: 1, session: 2, scope: "owner", event: "team.42", startMs: 1_800_000_000_000,
    });
  } finally {
    release();
  }
});

test("the colon id still arrives, and a slash id never does", () => {
  const { spy, fire } = armShell();
  const release = watchNoticeOpening(spy);
  try {
    fire({ payload: { document: 1, session: 2, scope: "owner", event: "team:42", startMs: 1_800_000_000_000 } });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({
      document: 1, session: 2, scope: "owner", event: "team:42", startMs: 1_800_000_000_000,
    });
    fire({ payload: { document: 1, session: 2, scope: "owner", event: "team/42", startMs: 1_800_000_000_000 } });
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    release();
  }
});