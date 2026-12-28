/** @vitest-environment jsdom */
/**
 * A folder path that briefly drops out of the same visit must keep a manual collapse.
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

function visitAndCollapse(result: {
  current: { has: (key: string) => boolean; toggle: (key: string) => void };
}) {
  act(() => result.current.toggle("m|Work"));
  expect(result.current.has("m|Work")).toBe(false);
}

it("a path that briefly drops out of the same visit keeps the folder collapsed", () => {
  change.mockClear();
  const { result, rerender, unmount } = renderBranches();

  rerender({ open: "m|Work/Tea", visitId: "a" });
  expect(result.current.has("m|Work")).toBe(true);
  visitAndCollapse(result);

  rerender({ open: null, visitId: "a" });
  expect(result.current.has("m|Work")).toBe(false);
  rerender({ open: "m|Work/Tea", visitId: "a" });
  expect(result.current.has("m|Work")).toBe(false);
  expect(change).toHaveBeenCalledTimes(1);
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({ member: "folderBranches", action: "collapse", value: "p" }),
  );

  unmount();
});

it("leaving the visit after such a gap reveals the collapsed parent again", () => {
  change.mockClear();
  const { result, rerender, unmount } = renderBranches();

  rerender({ open: "m|Work/Tea", visitId: "a" });
  expect(result.current.has("m|Work")).toBe(true);
  visitAndCollapse(result);
  rerender({ open: null, visitId: "a" });
  rerender({ open: "m|Work/Tea", visitId: "a" });
  expect(result.current.has("m|Work")).toBe(false);

  rerender({ open: null, visitId: "b" });
  expect(result.current.has("m|Work")).toBe(false);
  rerender({ open: "m|Work/Tea", visitId: "a" });
  expect(result.current.has("m|Work")).toBe(true);
  expect(change).toHaveBeenCalledTimes(1);
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({ member: "folderBranches", action: "collapse", value: "p" }),
  );

  unmount();
});
