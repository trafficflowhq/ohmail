/** @vitest-environment jsdom */
/**
 * On a local device with no account preferences, a visit whose parent joins the folder map later
 * must still reveal it, and a deliberate toggle must win over the temporary reveal.
 */
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useFolderBranches } from "../../src/folder/use-folder-branches.js";

vi.mock("../../src/mail-state/account-display.js", () => ({
  useAccountDisplay: () => null,
}));

const tea = "m|Work/Tea";

it("a parent that joins the map after the visit reveals once it arrives on a local device", () => {
  const atVisit = new Map([["m|Work/Tea", { id: "c" }]]);
  const later = new Map([
    ["m|Work/Tea", { id: "c" }],
    ["m|Work", { id: "p" }],
    ["n|Work", { id: "q" }],
  ]);
  const { result, rerender, unmount } = renderHook(
    (props: { open: string | null; visitId: string | null; folders: Map<string, { id: string }> }) =>
      useFolderBranches(null, props.open, props.visitId, props.folders),
    { initialProps: { open: null, visitId: null, folders: atVisit } },
  );

  rerender({ open: tea, visitId: "c", folders: atVisit });
  expect(result.current.has("m|Work")).toBe(false);

  // The same visit continues while the parent folder joins the map.
  rerender({ open: tea, visitId: "c", folders: later });
  expect(result.current.has("m|Work")).toBe(true);
  // A sibling that is no parent stays closed.
  expect(result.current.has("n|Work")).toBe(false);

  // A deliberate collapse wins over the temporary reveal.
  act(() => result.current.toggle("m|Work"));
  expect(result.current.has("m|Work")).toBe(false);

  unmount();
});

it("a known parent stays open after the visit ends on a local device", () => {
  const folders = new Map([
    ["m|Work/Tea", { id: "c" }],
    ["m|Work", { id: "p" }],
  ]);
  const { result, rerender, unmount } = renderHook(
    (props: { open: string | null; visitId: string | null; folders: Map<string, { id: string }> }) =>
      useFolderBranches(null, props.open, props.visitId, props.folders),
    { initialProps: { open: null, visitId: null, folders } },
  );

  rerender({ open: tea, visitId: "c", folders });
  expect(result.current.has("m|Work")).toBe(true);

  // Leaving the folder keeps the locally persisted parent open.
  rerender({ open: tea, visitId: null, folders });
  expect(result.current.has("m|Work")).toBe(true);

  unmount();
});
