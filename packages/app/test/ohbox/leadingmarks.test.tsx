/** @vitest-environment jsdom */
/** A newest-first thread's row keeps its newest square in view: with no reader position the run starts at the newest. */
import { type ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SquaresRoomContext, useSquaresRun } from "../../src/ohbox/squares-run.js";

const room = { room: 100, pitch: 10, count: 20 };

function RoomWrapper({ children }: { children: ReactNode }) {
  return <SquaresRoomContext.Provider value={room}>{children}</SquaresRoomContext.Provider>;
}

afterEach(cleanup);

describe("the square run of a newest-first thread", () => {
  it("keeps the newest squares in view where the row has no reader position", () => {
    const { result, rerender } = renderHook(
      ({ current, newestFirst }: { current: number; newestFirst: boolean }) =>
        useSquaresRun(30, current, newestFirst),
      { initialProps: { current: -1, newestFirst: false }, wrapper: RoomWrapper },
    );
    expect(result.current?.from).toBe(21);
    expect(result.current?.to).toBe(30);
    expect(result.current?.scale[29]).toBe(1);
    // Only the order changes: the run must now rest on the newest (first) square.
    rerender({ current: -1, newestFirst: true });
    expect(result.current?.from).toBe(0);
    expect(result.current?.to).toBe(9);
    expect(result.current?.scale[0]).toBe(1);
  });

  it("keeps the window around the current square in the newest-first order", () => {
    const { result, rerender } = renderHook(
      ({ current, newestFirst }: { current: number; newestFirst: boolean }) =>
        useSquaresRun(30, current, newestFirst),
      { initialProps: { current: -1, newestFirst: true }, wrapper: RoomWrapper },
    );
    expect(result.current?.from).toBe(0);
    rerender({ current: 15, newestFirst: true });
    expect(result.current?.from).toBe(11);
    expect(result.current?.to).toBe(19);
    expect(result.current?.scale[15]).toBe(1);
  });
});
