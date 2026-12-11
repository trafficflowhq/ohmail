import { describe, it, expect } from "vitest";
import type { HelloConfig } from "../src/deps.js";
import { aiUnavailableOf } from "../src/routes/screening.js";

/**
 * Needs action, on an install without a model, reads as unavailable rather than as a switch that turns on and
 * then does nothing: the desktop's own engine included, with its own reason, not only self-host.
 */
function hello(flavor: HelloConfig["flavor"], ai: boolean): HelloConfig {
  return { flavor, features: { ai } } as unknown as HelloConfig;
}

describe("why Needs action cannot be turned on", () => {
  it("the desktop's engine without a model says so for this computer; self-host asks its administrator", () => {
    expect(aiUnavailableOf(hello("local", false), true)).toBe("no_model_here");
    expect(aiUnavailableOf(hello("selfhost", false), true)).toBe("no_model");
  });

  it("with a model, only the account's AI switch counts", () => {
    expect(aiUnavailableOf(hello("local", true), true)).toBeNull();
    expect(aiUnavailableOf(hello("local", true), false)).toBe("disabled");
    expect(aiUnavailableOf(hello("managed", false), true)).toBeNull();
    expect(aiUnavailableOf(undefined, false)).toBe("disabled");
  });
});
