import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "../packages/services/src/auth/auth-service.js";

/**
 * THE LENGTHS A PERSON IS TOLD ARE THE ONES THE SERVER HOLDS THEM TO. The sign-up page refused a long passphrase with
 * "at most 1024" while the server takes 256, so the sentence that states the rule sent the person back with the wrong one.
 */
const said = (file: string, path: readonly string[]): number[] => {
  const words = JSON.parse(readFileSync(new URL(`../packages/app/messages/${file}`, import.meta.url), "utf8")) as Record<string, unknown>;
  const sentence = path.reduce<unknown>((at, step) => (at as Record<string, unknown>)[step], words);
  return [...String(sentence).matchAll(/\d+/g)].map(([n]) => Number(n));
};

describe("the password lengths a refusal names", () => {
  it.each(["doors.en.json", "doors.de.json"])("sign-up, %s", (file) => {
    expect(said(file, ["join", "refusedPassword"])).toEqual([PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH]);
  });

  it.each(["account.en.json", "account.de.json"])("a change of the password, %s", (file) => {
    expect(said(file, ["passwordChange", "tooLong"])).toEqual([PASSWORD_MAX_LENGTH]);
  });
});
