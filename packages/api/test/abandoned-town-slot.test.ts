import { describe, expect, it, vi } from "vitest";
import { makePlaceSuggester, readPlaceQuestion } from "../src/calendar/places.js";
import { boxAddress, collection, loopback, placeBox } from "./_place-box.js";

/**
 * A town asked with a signal that is already aborted must not reserve the account's call: the next
 * town goes out at once, and a third town right after is still held back as busy.
 */

describe("an abandoned town's slot", () => {
  it("a cancelled first question reserves nothing; the next town still waits its second", async () => {
    const box = await placeBox();
    try {
      box.answer(() => ({ status: 200, body: collection() }));
      const resolver = { resolve: vi.fn(loopback.resolve) };
      const suggester = makePlaceSuggester(
        { address: boxAddress(box), token: null },
        { resolver, now: () => 1_000_000 },
      );

      const first = new AbortController();
      first.abort();
      const abandoned = await suggester.suggest("acct-1", readPlaceQuestion({ text: "bern" }), { signal: first.signal });
      expect(abandoned.state).toBe("down");
      expect(resolver.resolve).not.toHaveBeenCalled();
      expect(box.asked.length).toBe(0);

      const second = await suggester.suggest("acct-1", readPlaceQuestion({ text: "berlin" }));
      expect(second.state).toBe("ok");
      expect(box.asked.length).toBe(1);

      const third = await suggester.suggest("acct-1", readPlaceQuestion({ text: "basel" }));
      expect(third.state).toBe("busy");
      expect(box.asked.length).toBe(1);
    } finally {
      await box.close();
    }
  });
});