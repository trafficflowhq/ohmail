/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { organizingNoticeKey } from "@ohmail/app-logic/storage/persisted-ui";
import { NONE } from "../../src/host/contract.js";
import { ConnectionHost } from "../../src/frame/ConnectionHost.js";

vi.mock("../../src/frame/connection.js", () => ({
  useConnectionNotice: () => ({ kind: "noMailbox", title: "Empty" }),
}));
vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
}));

type HostProps = ComponentProps<typeof ConnectionHost>;

const FIRST = organizingNoticeKey("first-account");
const OTHER = organizingNoticeKey("other-account");

const host = {
  signals: { hostConnection: NONE },
  session: { scope: "first-account", state: {}, recover: () => undefined },
  capabilities: {},
} as unknown as HostProps["host"];
const STATE = { hasMailbox: false, setupHref: null };
const feed = {
  read: () => STATE,
  subscribe: () => () => undefined,
} as unknown as HostProps["feed"];
const commands = {} as unknown as HostProps["commands"];

interface PostedRow {
  readonly kind: string;
  readonly acts?: readonly { readonly onPress: () => void }[];
}

function mount() {
  const post = vi.fn();
  render(
    <ConnectionHost
      host={host}
      feed={feed}
      commands={commands}
      notices={{ post } as unknown as HostProps["notices"]}
    />,
  );
  return post;
}

/** The rows of the newest post the notice slot got. */
function lastRows(post: ReturnType<typeof vi.fn>): readonly PostedRow[] {
  return (post.mock.calls.at(-1)?.[1] ?? []) as readonly PostedRow[];
}

/** One storage event the way another window would send it, inside act so React sees it. */
function storageFor(key: string, value: string) {
  act(() => {
    window.dispatchEvent(
      new StorageEvent("storage", { key, storageArea: window.localStorage, newValue: value }),
    );
  });
}

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(FIRST);
  window.localStorage.removeItem(OTHER);
});

it("hides the empty mailbox notice with its last answer", () => {
  localStorage.clear();
  const post = mount();
  expect(lastRows(post).length).toBe(1);
  act(() => {
    lastRows(post).at(-1)?.acts?.at(-1)?.onPress();
  });
  expect(lastRows(post)).toEqual([]);
});

it("shows the empty mailbox notice again after another window resets the hiding", () => {
  localStorage.clear();
  const post = mount();
  act(() => {
    lastRows(post).at(-1)?.acts?.at(-1)?.onPress();
  });
  expect(lastRows(post)).toEqual([]);

  // Another window empties the dismissal record; an event for another account's key changes nothing.
  window.localStorage.setItem(FIRST, "[]");
  storageFor(OTHER, "[]");
  expect(lastRows(post)).toEqual([]);

  storageFor(FIRST, "[]");
  const rows = lastRows(post);
  expect(rows.length).toBe(1);
  expect(rows[0]?.kind).toBe("noMailbox");
  localStorage.clear();
});
