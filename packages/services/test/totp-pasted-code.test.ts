/**
 * An authenticator code as people hand it over: typed, or pasted the way the app draws it. A code is its six digits;
 * anything else is a code that does not match, never an error of the server.
 */
import { describe, expect, it } from "vitest";
import { newTotpSecret, totpNow, verifyTotp } from "../src/auth/totp.js";

const now = new Date(Date.UTC(2026, 11, 30, 12));
const secret = newTotpSecret();
const code = totpNow(secret, now);
const [first, last] = [code.slice(0, 3), code.slice(3)];
const check = (token: unknown, afterStep: number | null = null) =>
  verifyTotp({ secret, token: token as string, now, window: 1, afterStep });

describe("an authenticator code", () => {
  it.each([
    ["as it is", code],
    ["in two groups", `${first} ${last}`],
    ["in two groups with a narrow space", `${first}\u202f${last}`],
    ["with a dash", `${first}-${last}`],
    ["with a long dash", `${first}\u2013${last}`],
    ["with a line end and invisible marks", `\u2068${first}\u200b${last}\u2069\n`],
  ])("matches %s", (_, token) => {
    expect(check(token)).toEqual({ valid: true, timeStep: Math.floor(now.getTime() / 30_000) });
  });

  it("is spent in any spelling once its step is", () => {
    const step = check(code).timeStep;
    expect(check(`${first} ${last}`, step)).toEqual({ valid: false, timeStep: null });
  });

  it.each([
    ["nothing", ""],
    ["dashes alone", "------"],
    ["five digits", code.slice(1)],
    ["seven digits", `${code}0`],
    ["letters", "abcdef"],
    ["words around it", `my code is ${code}`],
    ["digits of another script", [...code].map((d) => String.fromCodePoint(0x660 + Number(d))).join("")],
    ["a number", Number(code)],
    ["no text at all", { code }],
  ])("does not match and does not throw: %s", (_, token) => {
    expect(check(token)).toEqual({ valid: false, timeStep: null });
  });
});
