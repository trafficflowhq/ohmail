/** @vitest-environment jsdom */
/**
 * The roster notice reads the same international domain on its title and its details the way the mailbox list's
 * address reads it: a human spelling, while the stored fact keeps the encoded form.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OrganizerNoticesInput } from "@ohmail/app-logic/mailboxes/pane/notices";
import { mailboxesNotices } from "../../../src/mailboxes/pane/notices.js";
import type { PaneMailState } from "../../../src/mailboxes/pane/pane.js";

const harness = vi.hoisted(() => ({
  host: {
    capabilities: { mailboxes: "none" },
    wires: { mailboxes: "none", gapLetters: "none", organizerNotice: vi.fn() },
  },
}));

vi.mock("../../../src/frame/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/frame/index.js")>()),
  useFrame: () => ({ host: harness.host, commands: {} }),
}));
vi.mock("../../../src/text/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/text/index.js")>()),
  useText: () => {
    const say = (key: string, values?: Record<string, unknown>): string =>
      typeof values?.address === "string" ? values.address : key;
    return Object.assign(say, { rich: say });
  },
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

const at = "@";
const encoded = ["Team", "xn--bcher-kva.test"].join(at);
const plainOne = ["East", "example.test"].join(at);

let facts: Facts = [stopped("north", encoded)] as Facts;
const useNotices = mailboxesNotices(
  () => ({ mailboxes: facts, refresh: async () => {} }) as unknown as PaneMailState,
);

describe("the roster notice's international address", () => {
  afterEach(() => {
    cleanup();
    facts = [stopped("north", encoded)] as Facts;
  });

  it("reads the address the way a reader would, in the title and in the details", () => {
    const { result, rerender } = renderHook(useNotices);
    expect(result.current[0]!.title).toBe(`Team${at}bücher.test`);
    facts = [stopped("north", encoded), stopped("east", plainOne)] as Facts;
    rerender();
    expect(result.current[0]!.title).toBe("noticeStoppedMany");
    expect(result.current[0]!.more?.rows).toEqual([`Team${at}bücher.test`, plainOne]);
  });

  it("leaves the stored fact in its encoded form", () => {
    renderHook(useNotices);
    expect(facts[0]!.address).toBe(encoded);
  });
});
