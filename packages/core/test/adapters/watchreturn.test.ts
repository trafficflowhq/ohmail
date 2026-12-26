import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FolderChangeGate } from "../../src/adapters/imap-notify.js";

describe("mail filed into a known folder while the watch was offline", () => {
  let onChange: ReturnType<typeof vi.fn>;
  let gate: FolderChangeGate;

  beforeEach(() => {
    vi.useFakeTimers();
    onChange = vi.fn();
    gate = new FolderChangeGate({ ignore: () => false, ownWrite: () => false, onChange });
  });
  afterEach(() => {
    gate.close();
    vi.useRealTimers();
  });

  it("asks for one visit when the reconnect baseline grew, not before the debounce", () => {
    gate.seed({ path: "Work", messages: 2, uidNext: 3, uidValidity: "7" });
    // Reconnect: the new connection's STATUS indicator states the folder's grown state.
    const replayed = { path: "Work", messages: 3, uidNext: 4, uidValidity: "7" };
    gate.seed(replayed);
    gate.notice(replayed);
    expect(onChange).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(150);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("stays quiet when a first-seen folder's baseline is repeated", () => {
    const first = { path: "Work", messages: 2, uidNext: 3, uidValidity: "7" };
    gate.seed(first);
    gate.seed(first);
    vi.advanceTimersByTime(150);
    expect(onChange).toHaveBeenCalledTimes(0);
  });
});