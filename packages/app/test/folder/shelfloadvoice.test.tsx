/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

/**
 * Opening the folder shelf with no folders yet: the loading note is said on arrival — drawn at once but kept
 * from a screen reader for a frame, then given — instead of standing marked busy and never released.
 */

const state = vi.hoisted(() => ({ ready: false, folders: [] as readonly { id: string }[] }));

vi.mock("@ohmail/app-logic/folder", async (load) => {
  const real = await load<typeof import("@ohmail/app-logic/folder")>();
  return {
    ...real,
    useFolderRailLive: () => ({ ready: state.ready, folders: state.folders, messages: [] }),
  };
});

vi.mock("@ohmail/app-logic/mail-state", async (load) => {
  const real = await load<typeof import("@ohmail/app-logic/mail-state")>();
  return { ...real, useMailState: () => ({ mailboxes: null }) };
});

vi.mock("@ohmail/app-logic/consent", async (load) => {
  const real = await load<typeof import("@ohmail/app-logic/consent")>();
  return { ...real, useConsent: () => ({}) };
});

vi.mock("../../src/frame/commands.js", async (load) => {
  const real = await load<typeof import("../../src/frame/commands.js")>();
  return {
    ...real,
    useFrame: () => ({ host: { wires: {}, session: {} }, route: {}, plan: {} }),
    useDragFeed: () => null,
  };
});

vi.mock("../../src/frame/feeds.js", async (load) => {
  const real = await load<typeof import("../../src/frame/feeds.js")>();
  return { ...real, useSignal: () => null };
});

vi.mock("../../src/frame/room.js", async (load) => {
  const real = await load<typeof import("../../src/frame/room.js")>();
  return { ...real, usePressWhereOn: () => null };
});

vi.mock("../../src/text/index.js", async (load) => {
  const real = await load<typeof import("../../src/text/index.js")>();
  return { ...real, useText: () => (key: string) => key };
});

vi.mock("../../src/folder/FolderRail.js", () => ({
  FolderRail: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

import { FolderRailSeat } from "../../src/folder/RailSeat.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  state.ready = false;
  state.folders = [];
});

it("the empty shelf's loading note is said on arrival, not held busy for good", () => {
  vi.useFakeTimers();
  const view = render(<FolderRailSeat />);
  const note = screen.getByRole("status");
  expect(note.textContent).toBe("folderLoading");
  expect(note.getAttribute("aria-busy")).toBeNull();
  expect(note.getAttribute("aria-label")).toBeNull();
  const held = note.querySelector("span[aria-hidden='true']");
  expect(held?.textContent).toBe("folderLoading");

  act(() => {
    vi.advanceTimersToNextFrame();
  });
  act(() => {
    vi.advanceTimersToNextFrame();
  });
  expect(screen.getByRole("status")).toBe(note);
  expect(note.textContent).toBe("folderLoading");
  expect(note.querySelector("[aria-hidden]")).toBeNull();

  state.ready = true;
  view.rerender(<FolderRailSeat />);
  expect(screen.queryByRole("status")).toBeNull();
});
