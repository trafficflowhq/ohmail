/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAfterVerbLanding } from "../../src/ohbox/landing.js";
import type { OhboxListInput } from "../../src/ohbox/types.js";

/* After a verb, the marker names "now": a clock correction that moved it back retires the marker,
   neither suspending nor landing. */

const letter = (id: string): EngineMessage =>
  ({
    id,
    accountId: "acct",
    mailboxId: "mb",
    subject: "a letter",
    date: "2026-12-01T09:00:00.000Z",
    updatedAt: "2026-12-01T09:00:00.000Z",
  }) as unknown as EngineMessage;

interface Marker {
  id: string;
  at: number;
}
type Rows = Parameters<typeof useAfterVerbLanding>[2];

/** Two plain rows: key equal to id, members and open target the letter itself. */
const rowsFor = (...msgs: EngineMessage[]): Rows =>
  msgs.map((m) => ({ key: m.id, members: [m], openTarget: m })) as unknown as Rows;

function mounted() {
  const marker: { current: Marker | null } = { current: null };
  const suspend = vi.fn();
  const onSelect = vi.fn();
  const setLandedOn = vi.fn();
  const afterVerb = vi.fn(() => "advance");
  const input = {
    selectedId: "a",
    readerId: "a",
    lastActed: marker,
    onSelect,
    columnHidden: () => false,
    afterVerb,
  } as unknown as OhboxListInput;
  const view = renderHook(
    (props: { all: EngineMessage[]; navRows: Rows }) =>
      useAfterVerbLanding(input, props.all, props.navRows, suspend, setLandedOn),
    { initialProps: { all: [letter("a"), letter("b")], navRows: rowsFor(letter("a"), letter("b")) } },
  );
  return { ...view, marker, suspend, onSelect, setLandedOn };
}

describe("useAfterVerbLanding with a corrected clock", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("the time stepping back past the verb retires the shell's marker", () => {
    vi.spyOn(Date, "now").mockReturnValue(10000);
    const { marker, rerender, suspend, onSelect, setLandedOn } = mounted();
    marker.current = { id: "a", at: 10000 };
    vi.mocked(Date.now).mockReturnValue(9000);
    rerender({ all: [letter("b")], navRows: rowsFor(letter("b")) });
    expect(suspend).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    expect(setLandedOn).not.toHaveBeenCalled();
  });

  it("the time stepping back past the verb retires the fallback marker", () => {
    vi.spyOn(Date, "now").mockReturnValue(10000);
    const { rerender, result, suspend, onSelect, setLandedOn } = mounted();
    result.current.verbTook.current = { id: "a", at: 10000 };
    vi.mocked(Date.now).mockReturnValue(9000);
    rerender({ all: [letter("b")], navRows: rowsFor(letter("b")) });
    expect(suspend).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    expect(setLandedOn).not.toHaveBeenCalled();
  });

  it("an age of exactly the fresh window still suspends the letter and lands on its neighbour", () => {
    vi.spyOn(Date, "now").mockReturnValue(10000);
    const { marker, rerender, suspend, onSelect, setLandedOn } = mounted();
    marker.current = { id: "a", at: 10000 };
    vi.mocked(Date.now).mockReturnValue(15000);
    rerender({ all: [letter("b")], navRows: rowsFor(letter("b")) });
    expect(suspend).toHaveBeenCalledTimes(1);
    expect(suspend).toHaveBeenCalledWith("a");
    expect(onSelect).toHaveBeenCalledWith("b");
    expect(setLandedOn).toHaveBeenCalledWith("b");
  });
});
