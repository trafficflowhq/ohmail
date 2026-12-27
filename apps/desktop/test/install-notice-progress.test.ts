/** @vitest-environment node */
import { describe, expect, it } from "vitest";

import { reportOfPayload } from "../src/update.js";
import { lineOf } from "../src/update-cadence.js";

const NEXT = "2.2.27";
const FAILED_AT = 1790000000000;

/** The native report shape: version is required, the rest the parser fills with honest fallbacks. */
function payload(downloaded: number | null, total: number | null, installFailedAt: number | null) {
  return {
    version: "2.2.26",
    state: "downloading",
    offered: NEXT,
    canCheck: false,
    canInstall: false,
    installFailedAt,
    ...(downloaded !== null || total !== null ? { downloaded, total } : {}),
  };
}

function report(downloaded: number | null, total: number | null, installFailedAt: number | null) {
  const parsed = reportOfPayload(payload(downloaded, total, installFailedAt));
  if (parsed === null) throw new Error("the parser refused the payload");
  return parsed;
}

describe("the failed install stands while the same update downloads again", () => {
  it("says failed:install with the bytes known or not", () => {
    for (const [downloaded, total] of [
      [50, 100],
      [null, null],
    ] as const) {
      const line = lineOf(report(downloaded, total, FAILED_AT));
      expect(line).toMatchObject({
        kind: "failed",
        failed: "install",
        version: NEXT,
        key: `failed:install@${FAILED_AT}`,
      });
      expect(line?.act, "nothing can press while the release is fetching").toBeUndefined();
    }
  });

  it("with no failed install, the download line keeps its progress", () => {
    const line = lineOf(report(50, 100, null));
    expect(line).toMatchObject({ kind: "downloading", version: NEXT, key: `downloading:${NEXT}` });
    expect(line?.progressPercent).toBe(50);
  });
});