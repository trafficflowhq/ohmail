/** @vitest-environment jsdom */
import React, { useEffect } from "react";
import { act, render, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { usePreferences, type PreferenceOperation, type PreferenceView } from "@ohmail/app-logic/consent";
import { foldersOpenedKey } from "@ohmail/app-logic/storage/persisted-ui";
import { useFolderBranches } from "../../../packages/app/src/folder/use-folder-branches.js";
import { useThreadOrder, writeThreadOrder } from "../../../packages/app/src/reader/thread-order.js";

import { useNotificationSettings } from "../../../packages/app/src/settings/browser/use-notification-settings.js";
import { readChannels, writeChannels, subscriptionWanted } from "@ohmail/app-logic/notices/browser-channels";
vi.mock("../../../packages/app/src/text/index.js", () => ({ useText: () => () => "" }));

let display: PreferenceView | null;
vi.mock("../../../packages/app/src/mail-state/account-display.js", () => ({ useAccountDisplay: () => display }));
const scope = "first-account";
const blank = { version: 1, entries: {} };
const tags = { member: "tagsEnabled", mode: "edit", action: "set", value: false } as const;
beforeEach(() => {
  localStorage.clear();
  display = null;
});

it.each([
  ["tagsEnabled", { code: "not_signed_in", retryable: true }],
  ["mailboxChip", { code: "not_signed_in" }],
  ["weekends", { code: "conflict", wire: { retryable: true } }],
  ["weekends", { code: "not_signed_in" }],
] as const)("resumes %s only on its account after signing back in", async (member, error) => {
  const calendar = member === "weekends";
  const entries: Record<string, unknown> = {};
  const send = vi
    .fn(async (op: PreferenceOperation, _id: string) => {
      const entry = { value: op.value ?? null, stamp: 4 };
      entries[op.member] = entry;
      return entry;
    })
    .mockRejectedValueOnce({ status: 409, ...error });
  const open = (account: string) => renderHook(() => usePreferences(account, send, calendar));
  const first = open(scope);
  await act(async () => {
    first.result.current.accept?.(blank);
    first.result.current.view?.change({ ...tags, member });
  });
  first.unmount();
  const other = open("another-account");
  await act(async () => other.result.current.accept?.(blank));
  expect(other.result.current.view?.values[member]).toBeUndefined();
  expect(send).toHaveBeenCalledTimes(1);
  other.unmount();
  const back = open(scope);
  await act(async () => back.result.current.accept?.(blank));
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  back.unmount();
  const device = open("fresh-device");
  act(() => device.result.current.accept?.({ ...blank, entries }));
  expect(device.result.current.view?.values[member]).toBe(false);
  device.unmount();
});

it("guards a retry within the final hour of retention", async () => {
  const send = vi
    .fn(async (_op: PreferenceOperation) => ({ value: false, stamp: 3 }))
    .mockRejectedValueOnce(new Error());
  const session = renderHook(() => usePreferences(scope, send));
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  try {
    await act(async () => {
      session.result.current.accept?.(blank);
      session.result.current.view?.change(tags);
    });
    clock.mockReturnValue(Date.now() + 23 * 3600000);
    await act(async () => session.result.current.accept?.(blank));
    expect(send.mock.calls[1]?.[0]).toMatchObject({ ifUnchanged: null });
  } finally {
    clock.mockRestore();
    session.unmount();
  }
});

it("paints the account cache on the first render", () => {
  const send = vi.fn();
  const session = renderHook(() => usePreferences(scope, send));
  act(() =>
    session.result.current.accept?.({ ...blank, entries: { tagsEnabled: { stamp: 3, value: false } } }),
  );
  session.unmount();
  const frames: unknown[] = [];
  const warm = renderHook(() => frames.push(usePreferences(scope, send).view?.values.tagsEnabled));
  expect(frames[0]).toBe(false);
  warm.unmount();
});

it("reads local thread order again in a mounted reader", () => {
  const reader = renderHook(() => useThreadOrder(scope));
  writeThreadOrder(scope, "top");
  reader.rerender();
  expect(reader.result.current[0]).toBe("top");
  reader.unmount();
});

const id = crypto.randomUUID();
const folders = new Map([["box|Work", { id }]]);
it.each([
  { legacy: ["all"], want: { foldersShowAll: true } },
  { legacy: ["box|Work"], want: { folderBranches: [id] } },
  { legacy: ["box|Work", "gone"], want: { folderBranches: [id] } },
])("imports only stated, live folder choices from $legacy", ({ legacy, want }) => {
  localStorage.setItem(foldersOpenedKey(scope), JSON.stringify(legacy));
  const changes: Record<string, unknown> = {};
  display = {
    values: {},
    rejected: false,
    change: (op) => {
      changes[op.member] = op.value;
    },
  };
  const hook = renderHook(() => useFolderBranches(scope, null, null, folders));
  expect(changes).toEqual(want);
  hook.unmount();
});

it("does not offer the same refused branch seed again", async () => {
  localStorage.setItem(foldersOpenedKey(scope), JSON.stringify(["box|Work"]));
  const send = vi
    .fn(async () => ({ value: [id], stamp: 4 }))
    .mockRejectedValueOnce({ status: 400, code: "validation_failed" });
  const start = () =>
    renderHook(() => {
      const session = usePreferences(scope, send);
      display = session.view;
      useFolderBranches(scope, null, null, folders);
      return session;
    });
  for (let i = 0; i < 2; i++) {
    const hook = start();
    await act(async () => hook.result.current.accept?.(blank));
    hook.unmount();
  }
  expect(send).toHaveBeenCalledTimes(1);
});

it("imports branches from a child mounted with the session", async () => {
  localStorage.setItem(foldersOpenedKey(scope), JSON.stringify(["box|Work"]));
  const send = vi.fn(async () => ({ value: [id], stamp: 5 }));
  function Rail() {
    useFolderBranches(scope, null, null, folders);
    return null;
  }
  function Shell() {
    const session = usePreferences(scope, send);
    display = session.view;
    useEffect(() => session.accept?.(blank), [session.accept]);
    return <Rail />;
  }
  const shell = render(<Shell />);
  await act(async () => {});
  expect(send).toHaveBeenCalledTimes(1);
  shell.unmount();
});

it("keeps the rejected seed after another preference is refused", async () => {
  const send = vi.fn().mockRejectedValue({ status: 400, code: "validation_failed" });
  const session = renderHook(() => usePreferences(scope, send));
  const branches = { member: "folderBranches", mode: "seed", action: "set", value: [id] } as const;
  const offer = () => session.result.current.view?.change({ ...branches, value: [id] });
  await act(async () => {
    session.result.current.accept?.(blank);
    offer();
  });
  await act(async () => session.result.current.view?.change(tags));
  await act(async () => offer());
  expect(send).toHaveBeenCalledTimes(2);
  session.unmount();
});

it("shares one change per mail category press and never shares the device switch", async () => {
  const change = vi.fn();
  display = { values: {}, change, rejected: false };
  const door = { permission: () => "granted", emitter: "none" } as const;
  const pane = renderHook(() =>
    useNotificationSettings(door as never, scope, true, { readChannels, writeChannels, subscriptionWanted }),
  );
  await act(async () => pane.result.current.pressMaster(false));
  expect(readChannels(scope).master).toBe(false);
  expect(change).not.toHaveBeenCalled();
  await act(async () => pane.result.current.pressMaster(true));
  for (const member of ["ohbox", "scheduled", "screener", "pairing"] as const) {
    act(() => pane.result.current.set({ ...pane.result.current.channels, [member]: false }));
    expect(change.mock.calls).toEqual([[{ member, action: "set", mode: "edit", value: false }]]);
    change.mockClear();
  }
  pane.unmount();
});
