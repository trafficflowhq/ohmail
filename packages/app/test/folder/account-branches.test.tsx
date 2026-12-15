/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it } from "vitest";
import { ConsentContext, consentVia, useConsentState } from "@ohmail/app-logic/consent";
import { foldersOpenedKey } from "@ohmail/app-logic/storage/persisted-ui";
import { useFolderBranches } from "../../src/folder/use-folder-branches.js";
import { useRailDisclosure } from "../../src/mail/account-display.js";

it("resolves old branches by mailbox and path and keeps a visit out of the shared set", async () => {
  const scope = "branch-account";
  const folders = new Map([
    ["left|Work", { id: crypto.randomUUID() }],
    ["right|Work", { id: crypto.randomUUID() }],
  ]);
  localStorage.setItem(foldersOpenedKey(scope), JSON.stringify(["all", "right|Work"]));
  const changes: unknown[] = [];
  const transport = {
    foldersStorable: true,
    ...consentVia(async (_, init) => {
      if (init?.method === "PATCH") {
        const { preference } = JSON.parse(String(init.body));
        changes.push(preference);
        return Response.json({
          stamp: changes.length,
          value: preference.action === "collapse" ? [] : preference.value,
        });
      }
      return Response.json({ dormancyDays: 60, uiPreferences: { version: 1, entries: {} } });
    }),
  };
  function Wrapper({ children }: { children: ReactNode }) {
    const consent = useConsentState(true, scope, transport);
    return <ConsentContext.Provider value={consent}>{children}</ConsentContext.Provider>;
  }
  const { result, rerender, unmount } = renderHook(
    ({ visit }: { visit: string | null }) => ({
      branches: useFolderBranches(scope, visit, visit, folders),
      tags: useRailDisclosure("tagsOpen"),
      folders: useRailDisclosure("foldersOpen"),
    }),
    { wrapper: Wrapper, initialProps: { visit: null as string | null } },
  );
  await waitFor(() => expect(changes).toHaveLength(2));
  expect(changes).toEqual([
    { mode: "seed", member: "foldersShowAll", action: "set", value: true },
    { mode: "seed", member: "folderBranches", action: "set", value: [folders.get("right|Work")!.id] },
  ]);
  expect(result.current.branches.has("left|Work")).toBe(false);
  rerender({ visit: "left|Work/Notes" });
  expect(result.current.branches.has("left|Work")).toBe(true);
  rerender({ visit: null });
  expect(result.current.branches.has("left|Work")).toBe(false);
  expect(changes).toHaveLength(2);
  act(() => result.current.branches.toggle("right|Work"));
  act(() => result.current.branches.toggle("all"));
  act(() => result.current.tags[1](true));
  act(() => result.current.folders[1](false));
  await waitFor(() => expect(changes).toHaveLength(6));
  expect(changes.slice(2)).toEqual([
    { mode: "edit", member: "folderBranches", action: "collapse", value: folders.get("right|Work")!.id },
    { mode: "edit", member: "foldersShowAll", action: "set", value: false },
    { mode: "edit", member: "tagsOpen", action: "set", value: true },
    { mode: "edit", member: "foldersOpen", action: "set", value: false },
  ]);
  unmount();
});
