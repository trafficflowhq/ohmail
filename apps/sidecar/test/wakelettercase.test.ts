import { describe, expect, it, vi } from "vitest";
import { startCloudWake } from "../src/cloud-wake.js";

describe("wake receipts with unusual letter case", () => {
  it("a JSON receipt counts whatever the case of its content type", async () => {
    for (const type of ["Application/JSON; charset=UTF-8", "application/json"] as const) {
      vi.useFakeTimers();
      const received: Array<string | null> = [];
      const kicks = vi.fn();
      const wake = startCloudWake({
        auth: {
          authedFetch: async (_, init) => {
            received.push(new Headers(init?.headers).get("x-ohmail-wait"));
            return new Response(JSON.stringify({ seq: "42" }), { headers: { "content-type": type } });
          },
        },
        onWake: kicks,
      });
      try {
        await vi.advanceTimersByTimeAsync(1);
        expect(kicks, type).toHaveBeenCalledTimes(1);
        expect(wake.live(), type).toBe("waiting");
        await vi.advanceTimersByTimeAsync(500);
        expect(received, type).toEqual(["start", "42"]);
        expect(kicks, type).toHaveBeenCalledTimes(1);
      } finally {
        wake.stop();
        vi.useRealTimers();
      }
    }
  });
});