/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { EngineDraft } from "@ohmail/wire";
import { type OhmailEngine, type EntityReader } from "@ohmail/client-engine";
import { expect, it } from "vitest";
import { useComposerLists } from "../../src/writing/composer-lists.js";

it("does not revive a placeholder when the landed row is hidden by a queued discard", () => {
  const pending = { id: "temporary", pendingCreate: "create", status: "draft" } as EngineDraft;
  let visible = [pending];
  let receipt: { id: string; revision: string } | null = null;
  const reader = {
    list: (type: string) => (type === "draft" ? visible : [{ id: "mail" }]),
    get: () => undefined,
  } as unknown as EntityReader;
  const engine = {
    createdDraftOf: () => receipt,
    store: { isTombstoned: () => false },
  } as unknown as OhmailEngine;
  const { result, rerender } = renderHook((stamp: number) => useComposerLists(engine, reader, stamp), {
    initialProps: 1,
  });
  expect(result.current.drafts).toEqual([pending]);
  receipt = { id: "real", revision: "saved" };
  visible = [];
  rerender(2);
  expect(result.current.drafts).toEqual([]);
  rerender(3);
  expect(result.current.drafts).toEqual([]);
});
