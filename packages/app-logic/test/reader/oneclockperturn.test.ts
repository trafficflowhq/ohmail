import { describe, expect, it, vi } from "vitest";

vi.mock("@ohmail/client-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/client-engine")>();
  return { ...actual, platformZone: vi.fn(actual.platformZone) };
});

import { platformZone } from "@ohmail/client-engine";
import { headStamp, readerZone } from "../../src/reader/head-model.js";

const NOW = new Date("2026-11-10T10:30:00.000Z");
const ZONE = "Europe/Zurich";
const words = { yesterday: (time: string) => `yesterday ${time}` };

describe("the reader's zone is read from the device once per turn", () => {
  it("shares one reading over a long conversation and follows a changed device zone", async () => {
    vi.mocked(platformZone).mockReturnValue(ZONE);
    for (let i = 0; i < 250; i++) {
      const iso = new Date(NOW.getTime() - i * 3600000).toISOString();
      expect(headStamp(iso, NOW, readerZone(), "en", words)).toEqual(headStamp(iso, NOW, ZONE, "en", words));
    }
    expect(vi.mocked(platformZone)).toHaveBeenCalledTimes(1);

    await Promise.resolve();
    vi.mocked(platformZone).mockReturnValue("America/New_York");
    expect(readerZone()).toBe("America/New_York");
    expect(vi.mocked(platformZone)).toHaveBeenCalledTimes(2);

    await Promise.resolve();
    vi.mocked(platformZone).mockReturnValue(null);
    expect(readerZone()).toBe("UTC");
    expect(vi.mocked(platformZone)).toHaveBeenCalledTimes(3);
  });
});
