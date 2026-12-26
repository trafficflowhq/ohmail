/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useAskPage } from "../src/link-ask";
import { bodyFormatLocale, setBodyWords } from "../src/words";

/** One synthetic address; a held page is named by its language and this address alone. */
const ADDRESS = "https://versandbote.example/ticket";

/** A stable builder that records the language each page was written in. */
function builder(calls: string[]): (url: string) => string {
  return (url: string) => {
    calls.push(bodyFormatLocale());
    return `the page for ${url}`;
  };
}

/** Sequential blob names and a spy on revocation. */
function stubObjectUrls() {
  const urlStatics = URL as unknown as Record<string, unknown>;
  const had = { create: urlStatics.createObjectURL, revoke: urlStatics.revokeObjectURL };
  const revoked: string[] = [];
  let minted = 0;
  urlStatics.createObjectURL = (): string => { minted += 1; return `blob:https://app.example.test/${minted}`; };
  urlStatics.revokeObjectURL = (href: string): void => { revoked.push(href); };
  return {
    revoked,
    minted: () => minted,
    restore: () => {
      urlStatics.createObjectURL = had.create;
      urlStatics.revokeObjectURL = had.revoke;
    },
  };
}

describe("the ask page a prose holder holds", () => {
  it("is built again in the new language while the old page is still held", () => {
    const stub = stubObjectUrls();
    const calls: string[] = [];
    const make = builder(calls);
    const hooks: { unmount: () => void }[] = [];
    try {
      setBodyWords({ locale: "en", translatorOf: () => null });
      const first = renderHook(() => useAskPage(ADDRESS, make));
      const second = renderHook(() => useAskPage(ADDRESS, make));
      hooks.push(first, second);
      expect(first.result.current).toBe("blob:https://app.example.test/1");
      expect(second.result.current).toBe("blob:https://app.example.test/1");
      setBodyWords({ locale: "de", translatorOf: () => null });
      first.rerender();
      expect(first.result.current).toBe("blob:https://app.example.test/2");
      expect(calls).toEqual(["en", "de"]);
      // The english page is still held: nothing is taken back while the second holder stays in it.
      expect(stub.revoked).toEqual([]);
      second.rerender();
      expect(second.result.current).toBe("blob:https://app.example.test/2");
      expect(stub.revoked).toEqual(["blob:https://app.example.test/1"]);
    } finally {
      for (const hook of hooks) hook.unmount();
      setBodyWords(null);
      stub.restore();
    }
  });

  it("mints one page per language and takes each back with its last holder", () => {
    const stub = stubObjectUrls();
    const calls: string[] = [];
    const make = builder(calls);
    const hooks: { unmount: () => void }[] = [];
    try {
      setBodyWords({ locale: "en", translatorOf: () => null });
      const first = renderHook(() => useAskPage(ADDRESS, make));
      const second = renderHook(() => useAskPage(ADDRESS, make));
      hooks.push(first, second);
      setBodyWords({ locale: "de", translatorOf: () => null });
      first.rerender();
      second.rerender();
      // One mint per language: the second holder joins the german page, nothing new is built.
      expect(calls).toEqual(["en", "de"]);
      expect(stub.minted()).toBe(2);
    } finally {
      for (const hook of hooks) hook.unmount();
      setBodyWords(null);
      stub.restore();
    }
    // The german page is taken back once, with its last holder.
    expect(stub.revoked.filter((href) => href === "blob:https://app.example.test/2")).toHaveLength(1);
  });
});