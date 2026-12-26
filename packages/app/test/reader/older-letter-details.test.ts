/** @vitest-environment jsdom */
/**
 * Older letters stored without a To or without a Cc: the details must stay readable, and the
 * folded header unchanged — the absent list is simply absent, never a crash.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { useLetterHeadPresentation } from "../../src/reader/LetterHead.js";
import { letter } from "./support/fake-mail.js";

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ plan: { device: "desktop" } }),
}));
vi.mock("../../src/frame/room.js", () => ({
  useOwnAddresses: () => [],
  useMailboxName: () => () => null,
  useMailboxWord: () => () => null,
}));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useTimeZone: () => "UTC",
  useText: () => Object.assign((key: string) => key, { has: () => false }),
}));

afterEach(cleanup);

/** The letter with one stored field removed, as an older build stored it. */
const without = (m: EngineMessage, field: "to" | "cc"): EngineMessage =>
  Object.fromEntries(Object.entries(m).filter(([key]) => key !== field)) as EngineMessage;

const headOf = (message: EngineMessage) =>
  renderHook(() =>
    useLetterHeadPresentation({
      message,
      detailsState: [true, vi.fn()],
      unread: true,
      notice: null,
      copy: null,
      card: null,
      narrow: false,
      onPerson: vi.fn(),
    }),
  ).result.current.head;

describe("details on an older letter missing a recipient field", () => {
  it("shows the Cc alone when a received row was stored without To", () => {
    const lines = headOf(without(letter("older-cc", { cc: [{ name: "Ada", address: "cedar" }] }), "to"))
      .details!.lines;
    expect(lines.find((line) => line.term === "detail.cc")?.value).toBe("Ada cedar");
    expect(lines.some((line) => line.term === "detail.to")).toBe(false);
  });

  it("shows the To alone when a row was stored without Cc", () => {
    const lines = headOf(without(letter("older-to"), "cc")).details!.lines;
    expect(lines.find((line) => line.term === "detail.to")?.value).toBe("me@studio.example");
    expect(lines.some((line) => line.term === "detail.cc")).toBe(false);
  });

  it("drops the forwarded audience when a forward lost its To, keeping the Cc", () => {
    const forward = {
      ...letter("older-fwd", { cc: [{ name: "Ada", address: "cedar" }], subject: "Fwd: Report" }),
      local: true,
    };
    const head = headOf(without(forward, "to"));
    expect(head.audience).toBeUndefined();
    expect(head.details!.lines.find((line) => line.term === "detail.cc")?.value).toBe("Ada cedar");
  });

  it("prints To then Cc, in order, on an intact letter", () => {
    const lines = headOf(letter("intact", { cc: [{ name: "Ada", address: "cedar" }] })).details!.lines;
    const at = lines.findIndex((line) => line.term === "detail.to");
    expect(lines[at]?.value).toBe("me@studio.example");
    expect(lines[at + 1]?.term).toBe("detail.cc");
  });
});
