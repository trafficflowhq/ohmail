/** @vitest-environment jsdom */
/**
 * The unread blank above a folder's or tags' columns waits for the mailbox's own total before
 * it states a number: a mid-sync tally over rows is a claim about the whole pile, and wrong.
 */
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FolderModel } from "@ohmail/app-logic/folder";
import type { TagsModel } from "@ohmail/app-logic/tags";
import { FolderAbove } from "../../src/folder/FolderAbove.js";
import { TagsAbove } from "../../src/tags/TagsAbove.js";

/** The blank each render of the meeting handed over, newest last. */
const blanks = vi.hoisted(() => ({ held: [] as Array<{ label: string; hot: boolean } | null> }));
/** The stubbed words: the key stands for itself, except the unread sentence, which counts. */
const words = vi.hoisted(() => ({
  text: (key: string, values?: { count?: number }) =>
    key === "blank.unread" && values !== undefined ? `${values.count} unread` : key,
}));

vi.mock("../../src/place-list/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/place-list/index.js")>();
  return {
    ...actual,
    PlaceMeeting: (props: { blank: { label: string; hot: boolean } | null }): ReactNode => {
      blanks.held.push(props.blank);
      return null;
    },
  };
});

vi.mock("../../src/text/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/text/index.js")>();
  return { ...actual, useText: () => words.text };
});

vi.mock("../../src/frame/commands.js", async () => {
  const { NONE } = await import("../../src/host/index.js");
  return {
    useFrame: () => ({ host: { wires: { olderBody: NONE }, engine: undefined }, route: { open: null } }),
  };
});

function folderModel(count: number | undefined, loading = false): FolderModel {
  return {
    list: { visit: () => {}, rows: [{ id: "a", unread: true }] },
    count,
    loading,
    older: null,
  } as unknown as FolderModel;
}

/** Two tag groups, one shut, both holding the same one unread row. */
function tagsModel(count: number | undefined, loading = false): TagsModel {
  const row = { id: "a", unread: true };
  return {
    list: { visit: () => {}, rows: [] },
    tag: null,
    groups: [
      { tag: { id: "t-one" }, rows: [row], shut: false },
      { tag: { id: "t-two" }, rows: [row], shut: true },
    ],
    count,
    loading,
  } as unknown as TagsModel;
}

beforeEach(() => {
  blanks.held.length = 0;
});
afterEach(() => cleanup());

describe("the unread blank above a folder's and tags' columns", () => {
  it("one unread row with no total yet says nothing is unread", () => {
    render(<FolderAbove model={folderModel(undefined)} />);
    expect(blanks.held.at(-1)).toEqual({ label: "blank.none", hot: false });
    render(<TagsAbove model={tagsModel(undefined)} />);
    expect(blanks.held.at(-1)).toEqual({ label: "blank.none", hot: false });
  });

  it("with the total in hand it counts the unread rows once", () => {
    render(<FolderAbove model={folderModel(1)} />);
    expect(blanks.held.at(-1)).toEqual({ label: "1 unread", hot: true });
    render(<TagsAbove model={tagsModel(2)} />);
    expect(blanks.held.at(-1)).toEqual({ label: "1 unread", hot: true });
  });

  it("loading hands no blank at all", () => {
    render(<FolderAbove model={folderModel(undefined, true)} />);
    expect(blanks.held.at(-1)).toBeNull();
    render(<TagsAbove model={tagsModel(undefined, true)} />);
    expect(blanks.held.at(-1)).toBeNull();
  });
});
