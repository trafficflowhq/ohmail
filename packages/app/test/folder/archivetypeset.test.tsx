/** @vitest-environment jsdom */
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { EngineContext } from "@ohmail/app-logic/engine";
import { useOlderBodyDoor, useStoreLetterBody } from "@ohmail/app-logic/reader";
import { SYNC_SETTLED } from "@ohmail/app-logic/session/sync-scheduler";
import type { ReactNode } from "react";
import { act } from "react";
import { afterEach, expect, it } from "vitest";
import { FOLDERS_ON, listFrame } from "../places/list-seat.js";
import { letter } from "../reader/support/mail.js";

afterEach(cleanup);

const ESCAPED = "R&amp;D";

function store(html: string | null) {
  const older = letter("older", { snippet: ESCAPED });
  delete older.body;
  const { host } = listFrame({
    letters: [],
    first: "#/ohbox",
    consent: FOLDERS_ON,
    engine: () => ({
      messageIsGone: () => false,
      readBodyOffMirror: async () => ({ state: "ready", text: ESCAPED, html }),
    }),
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <EngineContext.Provider
      value={{ engine: host.engine, demo: false, serverDemo: false, sync: SYNC_SETTLED }}
    >
      {children}
    </EngineContext.Provider>
  );
  return { older, wrapper };
}

function wire(html: string | null) {
  return {
    body: async () => ({
      kind: "ok" as const,
      text: ESCAPED,
      html,
      withheld: null,
      loadedRemoteContent: false,
      unsubscribe: "no_header" as const,
      unsubscribeUrl: null,
    }),
  };
}

/** Open the reach-past door for the letter and wait until it answers in full. */
async function openFull(older: { id: string }, html: string | null) {
  const { result } = renderHook(() => useOlderBodyDoor(wire(html)));
  act(() => result.current.open(older.id));
  await waitFor(() => expect(result.current.bodyFor(older).state).toBe("full"));
  return result;
}

it("a letter with HTML reads its escaped entities once in both full answers", async () => {
  const html = "<p>R&amp;D</p>";
  const { older, wrapper } = store(html);
  const door = await openFull(older, html);
  const { result } = renderHook(() => useStoreLetterBody(older), { wrapper });
  await waitFor(() => expect(result.current?.body.state).toBe("full"));
  expect(door.current.bodyFor(older).text).toBe("R&D");
  expect(door.current.bodyFor(older).html).toBe(html);
  expect(result.current?.body.text).toBe("R&D");
  expect(result.current?.body.html).toBe(html);
});

it("a plain letter keeps its literal character references with no HTML", async () => {
  const { older, wrapper } = store(null);
  const door = await openFull(older, null);
  const { result } = renderHook(() => useStoreLetterBody(older), { wrapper });
  await waitFor(() => expect(result.current?.body.state).toBe("full"));
  expect(door.current.bodyFor(older).text).toBe(ESCAPED);
  expect(door.current.bodyFor(older).html).toBeNull();
  expect(result.current?.body.text).toBe(ESCAPED);
  expect(result.current?.body.html).toBeNull();
});
