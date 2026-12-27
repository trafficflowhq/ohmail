import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FolderChangeGate, type FolderWatchEvent } from "../../src/adapters/imap-notify.js";

describe("a recreated folder wakes the watch even after a recent local write", () => {
  let onChange: ReturnType<typeof vi.fn>;
  let events: FolderWatchEvent[];
  let gate: FolderChangeGate;

  beforeEach(() => {
    vi.useFakeTimers();
    onChange = vi.fn();
    events = [];
    gate = new FolderChangeGate({
      ignore: () => false,
      ownWrite: () => true,
      onChange,
      onEvent: (event) => events.push(event),
    });
  });
  afterEach(() => {
    gate.close();
    vi.useRealTimers();
  });

  it("asks for a visit when a larger epoch arrives inside the local write window", () => {
    gate.seed({ path: "Work", uidValidity: "7", uidNext: 10 });
    gate.seed({ path: "Work", uidValidity: "8", uidNext: 3 });
    gate.notice({ path: "Work", uidValidity: "8", uidNext: 3 });
    expect(events).toEqual(["notice", "change", "notice", "same"]);
    vi.advanceTimersByTime(149);
    expect(onChange).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(1);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("still treats a repeated first baseline after a local write as an echo", () => {
    const gate2 = new FolderChangeGate({
      ignore: () => false,
      ownWrite: () => true,
      onChange,
      onEvent: (event) => events.push(event),
    });
    const first = { path: "Work", uidValidity: "7", uidNext: 10 };
    gate2.seed(first);
    gate2.notice({ path: "Work", uidValidity: "7", uidNext: 11 });
    expect(events).toEqual(["notice", "echo"]);
    vi.advanceTimersByTime(150);
    expect(onChange).toHaveBeenCalledTimes(0);
  });
});