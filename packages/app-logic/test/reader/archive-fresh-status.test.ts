/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useStoreLetterBody } from "../../src/reader/open-conversation.js";

/**
 * A letter reopened after a failure must ask again: while its second read runs it shows loading over the
 * snippet, never the previous verdict.
 */

const world = vi.hoisted(() => {
  const deferreds: { id: string; resolve: (out: unknown) => void }[] = [];
  const engine = {
    messageIsGone: () => false,
    readBodyOffMirror: (id: string) =>
      new Promise((resolve) => {
        deferreds.push({ id, resolve });
      }),
  };
  return { deferreds, engine };
});

vi.mock("../../src/engine/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/engine/index.js")>();
  return { ...actual, useEngineOrNull: () => world.engine };
});

const letterA = { id: "letter-a", snippet: "brief" } as EngineMessage;

afterEach(cleanup);

it("a reopened letter reads again and shows loading, not the old failure", async () => {
  const { result, rerender } = renderHook(
    ({ open }: { open: EngineMessage | null }) => useStoreLetterBody(open),
    {
      initialProps: { open: letterA },
    },
  );

  // first visit reads, and the store answers failed.
  expect(world.deferreds[0].id).toBe("letter-a");
  await act(async () => {
    world.deferreds[0].resolve({ state: "failed", errorClass: "network" });
  });
  expect(result.current?.body.state).toBe("failed");

  // close the letter, then reopen the same one.
  rerender({ open: null });
  rerender({ open: letterA });

  // the second visit starts at loading over the snippet, and asks once more.
  expect(result.current?.body.state).toBe("loading");
  expect(result.current?.body.text).toBe("brief");
  expect(world.deferreds[1].id).toBe("letter-a");

  // the second read lands ready: full with its text.
  await act(async () => {
    world.deferreds[1].resolve({ state: "ready", text: "Pears", html: null });
  });
  expect(result.current?.body.state).toBe("full");
  expect(result.current?.body.text).toBe("Pears");

  // seeing the same letter again asks nothing new.
  rerender({ open: letterA });
  await act(async () => {});
  expect(world.deferreds.length).toBe(2);
  expect(result.current?.body.state).toBe("full");
});
