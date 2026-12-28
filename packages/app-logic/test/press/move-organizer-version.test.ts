import type { PressVerdict } from "@ohmail/client-engine";
import { expect, it, vi } from "vitest";
import { reportFiling, type ReportContext } from "../../src/press/move-report.js";

/** A stub that reads the sentence the key names; the name rides the values, so it can show the reader was fed one. */
function context(): ReportContext {
  return {
    engine: {},
    press: {
      refusalCopy: { nobody: () => "nobody", named: () => "named", unknown: () => "unknown" },
      queuedSentence: (holder: string | null) => `waiting:${holder ?? "anyone"}`,
    },
    t: (key: string, values?: { name?: string }) =>
      values?.name !== undefined ? `${key} ${values.name}` : key,
    toast: vi.fn(),
  } as unknown as ReportContext;
}

/** One refused press: a 409 from the server, with the organizer facts the reader looks for. */
function refusedWith(details: Record<string, unknown>): PressVerdict {
  return {
    kind: "refused",
    refusal: { status: 409, code: "organized_elsewhere", details },
  } as unknown as PressVerdict;
}

it("an outdated organizer's refusal explains why after the move denial", () => {
  const verdict = refusedWith({ reason: "organizer_outdated", by: { name: "Studio" } });
  const report = reportFiling(context(), "reads", [verdict], false, () => "moved");
  expect(report.sentence).toBe("ohbox.toastMoveDenied ohbox.whyRefused.outdated Studio");
});

it("without a name the outdated refusal reads the unnamed sentence", () => {
  const verdict = refusedWith({ reason: "organizer_outdated", by: {} });
  const report = reportFiling(context(), "reads", [verdict], false, () => "moved");
  expect(report.sentence).toBe("ohbox.toastMoveDenied ohbox.whyRefused.outdatedUnknown");
});

it("another organizer keeps its plain copy", () => {
  const verdict = refusedWith({ by: { name: "Studio" } });
  const report = reportFiling(context(), "reads", [verdict], false, () => "moved");
  expect(report.sentence).toBe("named");
});
