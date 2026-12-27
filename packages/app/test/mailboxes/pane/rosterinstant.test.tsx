/** @vitest-environment jsdom */
/**
 * A single roster notice also names the change that made it, so a Dismiss kept from a former post does not
 * acknowledge a newer change on the same mailbox, while the same change reposted fresh is still acknowledged.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OrganizerNoticesInput } from "@ohmail/app-logic/mailboxes/pane/notices";
import { mailboxesNotices } from "../../../src/mailboxes/pane/notices.js";
import { createNoticeStore } from "../../../src/frame/notice-store.js";
import type { PaneMailState } from "../../../src/mailboxes/pane/pane.js";

const harness = vi.hoisted(() => {
  const acknowledged: string[] = [];
  const organizerNotice = vi.fn(async (id: string) => {
    acknowledged.push(id);
  });
  return {
    organizerNotice,
    acknowledged,
    host: {
      capabilities: { mailboxes: "none" },
      wires: { mailboxes: "none", gapLetters: "none", organizerNotice },
    },
  };
});

vi.mock("../../../src/frame/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/frame/index.js")>()),
  useFrame: () => ({ host: harness.host, commands: {} }),
}));
vi.mock("../../../src/text/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/text/index.js")>()),
  useText: () => Object.assign((key: string) => key, { rich: (key: string) => key }),
}));
vi.mock("../../../src/settings/menu.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/settings/menu.js")>()),
  settingsSection: vi.fn(),
}));

const AT = "2026-11-16T08:00:00.000Z";
const LATER = "2026-11-16T09:00:00.000Z";
type Facts = OrganizerNoticesInput["facts"];

const oneStopped = (at: string): Facts =>
  [
    {
      id: "a",
      address: "a.north@example.test",
      status: "connected",
      organizerRole: "reader" as const,
      organizedBy: { kind: "local", name: "grey laptop", since: AT },
      organizerState: "stopped" as const,
      organizerEventAt: at,
      organizerEventSeenAt: null,
    },
  ] as Facts;

let facts: Facts = oneStopped(AT);
const useNotices = mailboxesNotices(
  () => ({ mailboxes: facts, refresh: async () => {} }) as unknown as PaneMailState,
);

describe("the single roster notice's saved Dismiss", () => {
  afterEach(() => {
    cleanup();
    harness.acknowledged.length = 0;
    facts = oneStopped(AT);
  });

  it.each([
    ["a change at another hour", LATER, []],
    ["the same change reposted fresh", AT, ["a"]],
  ])("%s", async (_case, at, expected) => {
    const store = createNoticeStore();
    const { result, rerender } = renderHook(useNotices);
    store.post("mailboxes", result.current);
    const dismiss = store.read()[0]!.acts![0]!.onPress;
    facts = oneStopped(at);
    rerender();
    store.post("mailboxes", result.current);
    await act(async () => {
      dismiss();
    });
    expect(harness.acknowledged).toEqual(expected);
  });
});
