/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useReadWiring, type WiringParts } from "../../src/ohbox/read-wiring.js";
import type { Hold } from "../../src/ohbox/hold.js";
import type { OhboxListInput } from "../../src/ohbox/types.js";
import { msg, type EngineMessage } from "./harness.js";

afterEach(cleanup);

const letterA = msg({ id: "letter-a", threadId: "thread-one" });
const letterB = msg({ id: "letter-b", threadId: "thread-one" });
const letterC = msg({ id: "letter-c", threadId: "thread-one" });
const letterD = msg({ id: "letter-d", threadId: "thread-two" });

const conversationOf = (id: string): readonly EngineMessage[] =>
  id === letterC.id ? [letterA, letterB, letterC] : id === letterD.id ? [letterD] : [];

const inputFor = (selectedId: string | null): OhboxListInput =>
  ({ selectedId, conversationOf, columnHidden: () => true }) as unknown as OhboxListInput;

const partsFor = (opened: string[]): WiringParts =>
  ({
    shown: [],
    selected: null,
    open: (m: EngineMessage) => opened.push(m.id),
  }) as unknown as WiringParts;

function render() {
  const opened: string[] = [];
  return renderHook(
    ({ id }: { id: string | null }) => useReadWiring(inputFor(id), {} as Hold, partsFor(opened)),
    {
      initialProps: { id: null as string | null },
    },
  );
}

it("the choice stands when a press leads a letter the snapshot does not hold yet", () => {
  const { result, rerender } = render();
  const { walk } = result.current;
  walk.publish({ messages: [letterA, letterB], here: letterB.id, openedId: letterB.id });
  /* A press on the newer reply with no reader on screen: the press waits, and the reader mounts after. */
  walk.pending = letterA.id;
  result.current.stripOpen(letterC);
  rerender({ id: letterC.id });
  expect(walk.pending, "the press meant for this conversation was dropped").toBe(letterA.id);
  expect(walk.get(), "the square ring was cleared with the press").not.toBeNull();
});

it("the ring clears when the new letter belongs to no conversation of the press", () => {
  const { result, rerender } = render();
  const { walk } = result.current;
  walk.publish({ messages: [letterA, letterB], here: letterB.id, openedId: letterB.id });
  walk.pending = letterA.id;
  result.current.stripOpen(letterC);
  rerender({ id: letterC.id });
  rerender({ id: letterD.id });
  expect(walk.pending, "a press for another conversation still waits").toBeNull();
  expect(walk.get(), "the ring of the other conversation stands").toBeNull();
});
