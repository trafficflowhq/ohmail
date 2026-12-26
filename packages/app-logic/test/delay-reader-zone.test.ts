import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectionReason } from "../src/mail-state/connection-reason.js";
import { setFormatWords } from "../src/text/format-words.js";

const say = (key: string, values?: Record<string, string | number>) => String(values?.since ?? key);

const behind = (over: { serviceState?: "delayed" } = {}) =>
  ({ key: "behind", asOf: "2026-12-26T12:00:00Z", ...over }) as Parameters<typeof connectionReason>[0];

const reader = (zone: string) => ({ locale: "en" as const, zone });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-26T14:00:00Z"));
  setFormatWords({ zone: () => "UTC", locale: () => "en", translatorOf: () => null });
});

afterEach(() => {
  setFormatWords(null);
  vi.useRealTimers();
});

it("a noon UTC check behind an outage reads 21:00 in the reader's Tokyo zone", () => {
  const plain = connectionReason(behind(), say, say, false, "account", reader("Asia/Tokyo"));
  expect(plain?.title).toBe("21:00");
  const delayed = connectionReason(
    behind({ serviceState: "delayed" }),
    say,
    say,
    false,
    "account",
    reader("Asia/Tokyo"),
  );
  expect(delayed?.title).toBe("21:00");
});

it("with the reader in the format register's zone the stamp keeps the register's reading", () => {
  const said = connectionReason(behind(), say, say, false, "account", reader("UTC"));
  expect(said?.title).toBe("12:00");
});
