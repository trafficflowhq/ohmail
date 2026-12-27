/** @vitest-environment jsdom */
/**
 * A parent renamed under an open folder: the reveal follows the same visit id to the new path,
 * ids unchanged; a manual collapse of the renamed parent stays closed.
 */
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useFolderBranches } from "../../src/folder/use-folder-branches.js";

const { change } = vi.hoisted(() => ({ change: vi.fn() }));

vi.mock("../../src/mail-state/account-display.js", () => ({
  useAccountDisplay: () => ({ change, values: { folderBranches: [] } }),
}));

const workWorld = new Map([
  ["m|Work", { id: "p" }],
  ["m|Work/Tea", { id: "c" }],
]);
const officeWorld = new Map([
  ["m|Office", { id: "p" }],
  ["m|Office/Tea", { id: "c" }],
]);

function renderBranches() {
  return renderHook(
    (props: { open: string | null; visitId: string | null; folders: ReadonlyMap<string, { id: string }> }) =>
      useFolderBranches(null, props.open, props.visitId, props.folders),
    { initialProps: { open: null, visitId: null, folders: workWorld } },
  );
}

it("renaming the parent keeps the reveal on the new path", () => {
  change.mockClear();
  const { result, rerender, unmount } = renderBranches();

  rerender({ open: "m|Work/Tea", visitId: "c", folders: workWorld });
  expect(result.current.has("m|Work")).toBe(true);

  rerender({ open: "m|Office/Tea", visitId: "c", folders: officeWorld });
  expect(result.current.has("m|Office")).toBe(true);
  expect(result.current.has("m|Work")).toBe(false);
  expect(change).not.toHaveBeenCalled();

  unmount();
});

it("a manual collapse of the renamed parent stays closed across a rerender", () => {
  change.mockClear();
  const { result, rerender, unmount } = renderBranches();

  rerender({ open: "m|Office/Tea", visitId: "c", folders: officeWorld });
  expect(result.current.has("m|Office")).toBe(true);

  act(() => result.current.toggle("m|Office"));
  expect(result.current.has("m|Office")).toBe(false);

  rerender({ open: "m|Office/Tea", visitId: "c", folders: new Map(officeWorld) });
  expect(result.current.has("m|Office")).toBe(false);
  expect(change).toHaveBeenCalledTimes(1);
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({ member: "folderBranches", action: "collapse", value: "p" }),
  );

  unmount();
});
