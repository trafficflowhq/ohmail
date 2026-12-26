/** @vitest-environment jsdom */
/**
 * The roster notice names in the slot the pair of mailbox changes that made it, so a Dismiss kept from one post
 * answers that pair only, and not whatever pair with the same count stands in its place.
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
type Facts = OrganizerNoticesInput["facts"];

const stopped = (id: string, address: string) => ({
  id,
  address,
  status: "connected",
  organizerRole: "reader" as const,
  organizedBy: { kind: "local", name: "grey laptop", since: AT },
  organizerState: "stopped" as const,
  organizerEventAt: AT,
  organizerEventSeenAt: null,
});

const pair = (one: string, two: string): Facts =>
  [stopped(one, `${one}.north@example.test`), stopped(two, `${two}.south@example.test`)] as Facts;

let facts: Facts = pair("a", "b");
const useNotices = mailboxesNotices(
  () => ({ mailboxes: facts, refresh: async () => {} }) as unknown as PaneMailState,
);

describe("the roster notice's saved Dismiss", () => {
  afterEach(() => {
    cleanup();
    harness.acknowledged.length = 0;
    facts = pair("a", "b");
  });

  it("is not answered by the pair that took its place", async () => {
    const store = createNoticeStore();
    const { result, rerender } = renderHook(useNotices);
    store.post("mailboxes", result.current);
    const dismiss = store.read()[0]!.acts![0]!.onPress;
    facts = pair("c", "d");
    rerender();
    store.post("mailboxes", result.current);
    await act(async () => {
      dismiss();
    });
    expect(harness.acknowledged).toEqual([]);
  });

  it("still acknowledges the pair it names when the same pair is reposted fresh", async () => {
    const store = createNoticeStore();
    const { result, rerender } = renderHook(useNotices);
    facts = pair("c", "d");
    rerender();
    store.post("mailboxes", result.current);
    const dismiss = store.read()[0]!.acts![0]!.onPress;
    facts = pair("c", "d");
    rerender();
    store.post("mailboxes", result.current);
    await act(async () => {
      dismiss();
    });
    expect(harness.acknowledged).toEqual(["c", "d"]);
  });
});
