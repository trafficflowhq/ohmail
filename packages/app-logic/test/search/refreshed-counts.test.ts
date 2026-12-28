/** @vitest-environment jsdom */
/**
 * A repeated search answered without a summary drops the earlier question's counts: the hook must report null so the
 * device counts over its own rows, and a press must not bring the old numbers back. The earlier answer stands only
 * while a facet is pressed, where narrowing keeps the base counts.
 */
import { renderHook } from "@testing-library/react";
import type { ServerSearchFacets, StoreSearchMeta } from "@ohmail/client-engine";
import { describe, expect, it } from "vitest";
import { useStoreFacets, type Pressed } from "../../src/search/facets.js";

const seven: ServerSearchFacets = {
  folder: { INBOX: 7 },
  sender: [{ address: "sender@example.test", count: 7 }],
  hasAttachments: { true: 2, false: 5 },
  unread: { true: 0, false: 7 },
};

const meta = (facets: ServerSearchFacets | null, total: number, exact: boolean): StoreSearchMeta =>
  ({
    total,
    grouped: true,
    totalExact: exact,
    about: null,
    tier: "exact",
    ms: 4,
    bounded: false,
    indexed: null,
    facets,
    facetsExact: facets !== null && exact,
    importing: false,
    fromMirror: false,
    waitedMs: null,
  }) as StoreSearchMeta;

const withSeven = meta(seven, 7, true);
const noSummary = meta(null, 1, false);
const refine = [{ group: "refine", label: "files" }] as Pressed;

function mount() {
  const asked = { current: { question: 1, text: "invoice" } };
  const hook = renderHook(
    ({ ready, pressed, question }: { ready: StoreSearchMeta | null; pressed: Pressed; question: number }) =>
      useStoreFacets(ready, pressed, question, asked),
    { initialProps: { ready: withSeven, pressed: [] as Pressed, question: 1 } },
  );
  const ask = (question: number, text: string) => {
    asked.current = { question, text };
  };
  return { hook, ask };
}

describe("a repeated search without a summary", () => {
  it("drops the earlier counts and keeps them dropped through a press", () => {
    const { hook, ask } = mount();
    expect(hook.result.current).toEqual({ q: "invoice", facets: seven, exact: true });
    ask(2, "later");
    hook.rerender({ ready: noSummary, pressed: [], question: 2 });
    expect(hook.result.current).toBeNull();
    ask(3, "narrowed");
    hook.rerender({ ready: noSummary, pressed: refine, question: 3 });
    expect(hook.result.current).toBeNull();
  });

  it("CONTROL: while a facet is pressed the earlier answer stands", () => {
    const { hook, ask } = mount();
    expect(hook.result.current).toEqual({ q: "invoice", facets: seven, exact: true });
    ask(2, "narrowed");
    hook.rerender({ ready: noSummary, pressed: refine, question: 2 });
    expect(hook.result.current).toEqual({ q: "invoice", facets: seven, exact: true });
  });
});
