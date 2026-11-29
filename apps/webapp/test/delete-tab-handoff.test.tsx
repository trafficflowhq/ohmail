/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { deleteIntentsKey } from "@ohmail/app-logic/press/delete-intents";
import {
  useDeleteIntentReplay,
  useDeleteUndo,
  type HeldOutcome,
} from "@ohmail/app-logic/press/delete-undo";

it("finishes moving a letter to Trash in the tab that stays open", async () => {
  const scope = "tab-handoff-account";
  const key = deleteIntentsKey(scope);
  const deleted: string[] = [];
  const companion = renderHook(() => useDeleteIntentReplay({
    scope,
    now: Date.now,
    hydrated: async () => {},
    tell: () => {},
    copy: { retrying: () => "Retrying", failed: () => "Failed" },
    mutate: async (id) => {
      deleted.push(id);
      return { status: "confirmed" };
    },
  }));
  let release!: (outcome: HeldOutcome) => void;
  const interrupted = new Promise<HeldOutcome>((resolve) => { release = resolve; });
  const source = renderHook(() => useDeleteUndo({
    scope,
    owner: () => "filing-tab",
    refusal: () => null,
    toast: () => {},
    copy: { deleted: "Deleted", undo: "Undo", undone: "Undone", failed: "Failed", noUndo: "No undo" },
    mutate: () => interrupted,
  }));
  const notifyCompanion = () => window.dispatchEvent(new StorageEvent("storage", { key }));
  try {
    await act(async () => {
      expect(source.result.current.remove({ id: "letter" })).toBe(true);
      notifyCompanion();
    });
    expect(deleted).toEqual([]);

    // The filing tab leaves before its request reaches the mailbox.
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    notifyCompanion();
    await waitFor(() => expect(deleted).toEqual(["letter"]));
    await waitFor(() => expect(window.localStorage.getItem(key)).toBeNull());
  } finally {
    release({ status: "confirmed" });
    source.unmount();
    companion.unmount();
    window.localStorage.removeItem(key);
  }
});
