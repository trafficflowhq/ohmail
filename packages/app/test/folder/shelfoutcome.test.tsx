/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * An opened folder that holds nothing, or that the mail server no longer holds, says so in a status that is
 * announced: the same arrival hold as every other announced place.
 */

const model = vi.hoisted(() => ({
  current: {} as Record<string, unknown>,
}));

vi.mock("@ohmail/app-logic/folder", () => ({ useFolderModel: () => model.current }));
vi.mock("@ohmail/app-logic/lists/quick-find", () => ({ useQuickState: () => ({}) }));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("../../src/place-list/index.js", () => ({
  ListColumn: ({ children }: { children?: ReactNode }) => <>{children}</>,
  LetterRows: () => null,
  ListMenu: () => null,
}));
vi.mock("../../src/place-list/use-row-selection.js", () => ({ useMailRowSelection: () => ({}) }));
vi.mock("../../src/place-list/use-row-contact.js", () => ({ useRowContact: () => ({}) }));
vi.mock("../../src/place-list/cursor-window.js", () => ({
  useCursorWindow: () => ({ window: { start: 0, end: 0 } }),
}));
vi.mock("../../src/place-list/QuickFind.js", () => ({ useListFind: () => ({ filtering: false }) }));

import { FolderList } from "../../src/folder/FolderList.js";

afterEach(cleanup);

const seat = () => ({ plan: {}, route: {} }) as Parameters<typeof FolderList>[0];

const base = {
  list: { rows: [] },
  path: [],
  move: null,
  older: null,
  find: {},
  goneName: null,
  empty: false,
  loading: false,
};

const saidText = (key: string): string[] =>
  screen
    .getAllByRole("status")
    .filter((node) => node.textContent === key)
    .map((node) => node.textContent as string);

describe("the folder's answer when it holds nothing", () => {
  it("the empty folder and the gone folder each stand as the one status that says it", () => {
    model.current = { ...base, empty: true };
    const view = render(<FolderList {...seat()} />);
    expect(saidText("emptyTitle")).toHaveLength(1);

    model.current = { ...base, empty: false, goneName: "Trips" };
    view.rerender(<FolderList {...seat()} />);
    expect(saidText("gone")).toHaveLength(1);
  });

  it("the wait and the quiet status are left as they were", () => {
    model.current = { ...base, loading: true };
    render(<FolderList {...seat()} />);
    expect(document.body.textContent).toContain("loading");
    const hush = document.querySelector(".oh-vh");
    expect(hush?.getAttribute("role")).toBe("status");
    expect(hush?.textContent).toBe("");
    expect(document.body.textContent).not.toContain("olderLoading");
  });
});
