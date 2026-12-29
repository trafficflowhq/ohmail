/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Junk } from "../src/screener/list/Junk.js";

/** Keyboard focus stays in the Junk list while a server search runs; a press elsewhere keeps its own. */

vi.mock("../src/text/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/text/index.js")>();
  return { ...actual, useText: () => (key: string) => key, useLocale: () => "en" };
});

afterEach(cleanup);

const pressProps = (phase: "local" | "done" | "failed" | "searching") =>
  ({
    junk: {
      supported: true,
      phase: "ready",
      items: [],
      visible: [],
      mailboxes: [],
      nextCursor: null,
      olderLoading: false,
      reload: () => {},
      loadOlder: () => {},
      bodyFor: () => ({ phase: "idle" }),
      openBody: () => {},
      rescue: () => {},
      rescuing: () => false,
      dismissRescue: () => {},
      search: {
        query: "invoice",
        setQuery: () => {},
        phase,
        hits: [],
        localCount: 0,
        truncated: false,
        mailboxes: [],
        nextCursor: phase === "done" ? "next" : null,
        searchServer: vi.fn(),
      },
    },
    view: { openKey: null, open: null, full: false, select: () => {}, close: () => {} },
    scroller: { current: null },
  }) as unknown as Parameters<typeof Junk>[0];

const searching = (props: Parameters<typeof Junk>[0]) => (
  <Junk {...props} junk={{ ...props.junk, search: { ...props.junk.search, phase: "searching" } }} />
);
const seat = (inner: Parameters<typeof render>[0]) => (
  <div className="pl-scroll" tabIndex={-1}>
    {inner}
  </div>
);

describe("the search seat keeps the keyboard place", () => {
  it.each([
    ["local", "junkSearchServer"],
    ["done", "junkSearchContinue"],
    ["failed", "junkSearchRetry"],
  ] as const)("the %s press hands its place to the searching line", (phase, label) => {
    const props = pressProps(phase);
    const { rerender } = render(seat(<Junk {...props} />));
    const button = screen.getByRole("button", { name: label });
    button.focus();
    expect(document.activeElement).toBe(button);
    button.click();
    expect(props.junk.search.searchServer).toHaveBeenCalledTimes(1);
    rerender(seat(searching(props)));
    const host = document.querySelector<HTMLElement>('div[tabindex="-1"]');
    expect(document.activeElement).toBe(host);
    expect(screen.getByRole("status").textContent).toContain("junkSearching");
  });

  it("a press elsewhere keeps its own focus while the search runs", () => {
    const props = pressProps("local");
    const { rerender } = render(
      <>
        <button type="button">elsewhere</button>
        {seat(<Junk {...props} />)}
      </>,
    );
    const outside = screen.getByRole("button", { name: "elsewhere" });
    outside.focus();
    rerender(
      <>
        <button type="button">elsewhere</button>
        {seat(searching(props))}
      </>,
    );
    expect(document.activeElement).toBe(outside);
  });
});
