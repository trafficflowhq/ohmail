/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { EngineContext } from "@ohmail/app-logic/engine";
import { useOlderBodyDoor, useStoreLetterBody } from "@ohmail/app-logic/reader";
import { SYNC_SETTLED } from "@ohmail/app-logic/session/sync-scheduler";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { HostWires } from "../../src/host/wires.js";
import { Frame } from "../../src/frame/Frame.js";
import { TextProvider } from "../../src/text/index.js";
import { FOLDERS_ON, LIST_WORDS, listFrame } from "../places/list-seat.js";
import { letter } from "../reader/support/mail.js";

afterEach(cleanup);

const folder = "Projects" as ReturnType<typeof letter>["folder"];
const item = letter("old-letter", { folder, subject: "An older project", snippet: "Snippet text" });

async function openOlder(olderBody: HostWires["olderBody"]) {
  const { host } = listFrame({
    letters: [],
    consent: FOLDERS_ON,
    first: "#/folder/projects",
    more: { "folder:projects": { id: "projects", name: folder, mailboxId: item.mailboxId } },
    engine: () => ({
      storeCoverage: () => ({ state: "partial" }),
      listOlderAvailable: () => true,
      listOlder: async () => ({ state: "ready", items: [item], nextCursor: null }),
      storePageRow: () => item,
    }),
  });
  render(
    <TextProvider locale="en" messages={LIST_WORDS} timeZone="Europe/Zurich">
      <Frame host={{ ...host, wires: { ...host.wires, olderBody } }} />
    </TextProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: /An older project/ }));
}

it("loads the off-mirror body only on open and retries one failed read", async () => {
  const body = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValue({
    kind: "ok",
    text: "The full older letter",
    html: null,
    withheld: null,
    loadedRemoteContent: false,
    unsubscribe: "no_header",
    unsubscribeUrl: null,
  });
  await openOlder({ body });
  const tryAgain = await screen.findByRole("button", { name: "Try again" });
  expect(body.mock.calls).toEqual([["old-letter"]]);
  fireEvent.click(tryAgain);
  expect(await screen.findByText("The full older letter")).toBeTruthy();
  expect(body.mock.calls).toEqual([["old-letter"], ["old-letter"]]);
});

it("a damaged letter opened in an older folder stands under its note", async () => {
  const body = vi.fn().mockResolvedValue({
    kind: "ok",
    text: "The full older letter",
    html: null,
    withheld: null,
    damaged: true,
    loadedRemoteContent: false,
    unsubscribe: "no_header",
    unsubscribeUrl: null,
  });
  await openOlder({ body });
  const note = await screen.findByRole("alert");
  expect(note.textContent).toContain("This message arrived damaged");
  expect(note.compareDocumentPosition(screen.getByText("The full older letter"))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(screen.getByText("The full older letter")).toBeTruthy();
  expect(body.mock.calls).toEqual([["old-letter"]]);
});

it("renders a gone body as terminal and offers no retry", async () => {
  const body = vi.fn(async () => ({ kind: "gone" as const }));
  await openOlder({ body });
  await waitFor(() => expect(body.mock.calls.length).toBe(1));
  await waitFor(() => expect(document.body.textContent?.includes("Gone from your mail server")).toBe(true));
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

it("keeps a failing open single-flight and refuses a retry after ownership changes", async () => {
  let mayRead = true;
  let refuse!: () => void;
  const body = vi.fn(
    () =>
      new Promise<never>((_, reject) => {
        refuse = () => reject(new Error("unavailable"));
      }),
  );
  const { result } = renderHook(() => useOlderBodyDoor({ body }, () => mayRead));
  const row = { id: "old-letter", snippet: "Snippet text" };
  act(() => {
    result.current.open(row.id);
    result.current.open(row.id);
  });
  expect(body.mock.calls).toEqual([[row.id]]);
  await act(async () => refuse());
  expect(result.current.bodyFor(row).state).toBe("failed");
  mayRead = false;
  await act(async () => result.current.open(row.id, { retry: true }));
  expect(body.mock.calls).toEqual([[row.id]]);
  expect(result.current.bodyFor(row).state).toBe("failed");
});

it("a letter read from outside the copy keeps the note, a withheld one has none", async () => {
  const older = letter("older");
  delete older.body;
  let answer: Record<string, unknown> = { state: "ready", text: "Pears", html: null, damaged: true };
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
  const { result } = renderHook(() => useStoreLetterBody(older), { wrapper });
  await waitFor(() => expect(result.current?.body.state).toBe("full"));
  expect(result.current?.body.text).toBe("Pears");
  expect(result.current?.body.damaged).toBe(true);
  answer = { state: "ready", withheld: "storage_cap", text: "", html: null, damaged: true };
  act(() => {
    result.current?.retry();
  });
  await waitFor(() => expect(result.current?.body.state).toBe("withheld"));
  expect(result.current?.body.damaged).toBeUndefined();
});
