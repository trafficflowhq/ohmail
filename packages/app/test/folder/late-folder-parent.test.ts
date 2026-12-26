/** @vitest-environment jsdom */
/**
 * A late parent: visiting a nested folder whose parent joins the folder map afterwards must still reveal the parent.
 */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useFolderBranches } from "../../src/folder/use-folder-branches.js";

const { change } = vi.hoisted(() => ({ change: vi.fn() }));

vi.mock("../../src/mail-state/account-display.js", () => ({
  useAccountDisplay: () => ({ change, values: { folderBranches: [] } }),
  useRailDisclosure: () => [true, vi.fn()] as const,
}));

it("visiting a nested folder reveals its parent even when the parent arrives in the map later", () => {
  const tea = "m|Work/Tea";
  const atFirst = new Map([
    ["m|Work/Tea", { id: "c" }],
    ["n|Work", { id: "q" }],
  ]);
  const later = new Map([
    ["m|Work/Tea", { id: "c" }],
    ["m|Work", { id: "p" }],
    ["n|Work", { id: "q" }],
  ]);
  const { result, rerender, unmount } = renderHook(
    (props: { open: string | null; visitId: string | null; folders: Map<string, { id: string }> }) =>
      useFolderBranches(null, props.open, props.visitId, props.folders),
    { initialProps: { open: null, visitId: null, folders: atFirst } },
  );

  rerender({ open: tea, visitId: "c", folders: atFirst });
  // The same visit continues while the parent folder joins the map.
  rerender({ open: tea, visitId: "c", folders: later });
  expect(result.current.has("m|Work")).toBe(true);
  expect(change).not.toHaveBeenCalled();

  // Leaving the folder closes the temporary reveal again, still without a write.
  rerender({ open: tea, visitId: null, folders: later });
  expect(result.current.has("m|Work")).toBe(false);
  expect(change).not.toHaveBeenCalled();

  unmount();
});
