/** @vitest-environment jsdom */
/**
 * A detour: an unresolved visit in between must not block a later visit from revealing the parents again.
 */
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useFolderBranches } from "../../src/folder/use-folder-branches.js";

const { change } = vi.hoisted(() => ({ change: vi.fn() }));

vi.mock("../../src/mail-state/account-display.js", () => ({
  useAccountDisplay: () => ({ change, values: { folderBranches: [] } }),
  useRailDisclosure: () => [true, vi.fn()] as const,
}));

const folders = new Map([
  ["m|Work", { id: "p" }],
  ["m|Work/Tea", { id: "a" }],
]);

function renderBranches() {
  return renderHook(
    (props: { open: string | null; visitId: string | null }) =>
      useFolderBranches(null, props.open, props.visitId, folders),
    { initialProps: { open: null, visitId: null } },
  );
}

it("an unresolved visit between two folder visits clears the reveal again", () => {
  change.mockClear();
  const { result, rerender, unmount } = renderBranches();

  rerender({ open: "m|Work/Tea", visitId: "a" });
  expect(result.current.has("m|Work")).toBe(true);

  rerender({ open: null, visitId: "b" });
  expect(result.current.has("m|Work")).toBe(false);
  expect(change).not.toHaveBeenCalled();

  unmount();
});

it("returning after an unresolved visit reveals a manually collapsed parent again", () => {
  change.mockClear();
  const { result, rerender, unmount } = renderBranches();

  rerender({ open: "m|Work/Tea", visitId: "a" });
  act(() => result.current.toggle("m|Work"));
  expect(result.current.has("m|Work")).toBe(false);
  rerender({ open: "m|Work/Tea", visitId: "a" });
  expect(result.current.has("m|Work")).toBe(false);

  rerender({ open: null, visitId: "b" });
  rerender({ open: "m|Work/Tea", visitId: "a" });
  expect(result.current.has("m|Work")).toBe(true);
  expect(change).toHaveBeenCalledTimes(1);
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({ member: "folderBranches", action: "collapse", value: "p" }),
  );

  unmount();
});
