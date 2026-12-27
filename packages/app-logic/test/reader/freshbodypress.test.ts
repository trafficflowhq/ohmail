/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryMirrorStore, OhmailEngine, type EngineAdapter } from "@ohmail/client-engine";
import { useStoreLetterBody } from "../../src/reader/open-conversation.js";

/**
 * Try again after a stalled read must start a fresh fetch, not join the read still hanging:
 * an ordinary ask and a reopening keep sharing a pending read.
 */

const world = vi.hoisted(() => ({ engine: null as unknown }));

vi.mock("../../src/engine/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/engine/index.js")>();
  return { ...actual, useEngineOrNull: () => world.engine };
});

const deferreds: { id: string; resolve: (out: unknown) => void }[] = [];
const adapter = {
  fetchBody: (id: string) =>
    new Promise((resolve) => {
      deferreds.push({ id, resolve });
    }),
} as unknown as EngineAdapter;
const letterA = { id: "letter-a", snippet: "brief" } as EngineMessage;

afterEach(cleanup);

it("a fresh read starts on try again while the first read is still hanging", async () => {
  world.engine = new OhmailEngine({ adapter, store: new MemoryMirrorStore() });
  const { result } = renderHook(() => useStoreLetterBody(letterA));

  // the open's read is in the air; an ordinary ask joins it.
  expect(deferreds).toHaveLength(1);
  const joining = world.engine.readBodyOffMirror("letter-a");
  expect(deferreds).toHaveLength(1);

  // try again fetches fresh, over the read still hanging.
  await act(async () => {
    result.current!.retry();
  });
  expect(deferreds, "try again must start a fresh fetch").toHaveLength(2);

  // the stalled read lands late: the hook still waits for its own fresh read.
  await act(async () => {
    deferreds[0]!.resolve({ state: "ready", text: "old", html: null });
  });
  expect(await joining).toMatchObject({ state: "ready", text: "old" });
  expect(result.current?.body.state).toBe("loading");

  // an ordinary ask now joins the fresh read, and its answer fills the hook.
  const joiningAgain = world.engine.readBodyOffMirror("letter-a");
  expect(deferreds).toHaveLength(2);
  await act(async () => {
    deferreds[1]!.resolve({ state: "ready", text: "new", html: null });
  });
  expect(await joiningAgain).toMatchObject({ state: "ready", text: "new" });
  expect(result.current?.body).toMatchObject({ state: "full", text: "new" });
});
