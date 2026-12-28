/** @vitest-environment jsdom */
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { EngineContext } from "@ohmail/app-logic/engine";
import { useOlderBodyDoor, useStoreLetterBody } from "@ohmail/app-logic/reader";
import { SYNC_SETTLED } from "@ohmail/app-logic/session/sync-scheduler";
import type { ReactNode } from "react";
import { afterEach, expect, it } from "vitest";
import { FOLDERS_ON, listFrame } from "../places/list-seat.js";
import { letter } from "../reader/support/mail.js";

afterEach(cleanup);

const ESCAPED = "R&amp;D &#8212; 10 &lt; 12";
const READ = "R&D — 10 < 12";

let answer: Record<string, unknown> = { state: "failed" };

function store() {
  const older = letter("older", { snippet: ESCAPED });
  delete older.body;
  const { host } = listFrame({
    letters: [],
    first: "#/ohbox",
    consent: FOLDERS_ON,
    engine: () => ({
      messageIsGone: () => false,
      readBodyOffMirror: async () => answer,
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

it("the older letter's preview reads its escaped entities in both doors", async () => {
  const { older, wrapper } = store();
  const { result: door } = renderHook(() => useOlderBodyDoor(undefined));
  expect(door.current.bodyFor(older).text).toBe(READ);
  const { result } = renderHook(() => useStoreLetterBody(older), { wrapper });
  await waitFor(() => expect(result.current?.body.state).toBe("failed"));
  expect(result.current?.body.text).toBe(READ);
});

it("a full store answer keeps its literal text, no entities read", async () => {
  answer = { state: "ready", text: "R&amp;D", html: null };
  const { older, wrapper } = store();
  const { result } = renderHook(() => useStoreLetterBody(older), { wrapper });
  await waitFor(() => expect(result.current?.body.state).toBe("full"));
  expect(result.current?.body.text).toBe("R&amp;D");
  answer = { state: "failed" };
});
