/**
 * A provider switched off locally is said as unavailable, not as a timeout the server retries.
 */
import { describe, expect, it } from "vitest";
import { connectFaultKeyOf } from "@ohmail/app-logic/calendar/setup";
import calsetupDe from "../../messages/calsetup.de.json" with { type: "json" };
import calsetupEn from "../../messages/calsetup.en.json" with { type: "json" };

type Tree = { readonly [key: string]: string | Tree };
function said(tree: Tree, key: string): string | undefined {
  let at: string | Tree | undefined = tree;
  for (const part of key.split(".")) at = typeof at === "object" ? at[part] : undefined;
  return typeof at === "string" ? at : undefined;
}

describe("a calendar provider switched off", () => {
  it("is named as unavailable in both languages, not as a server that did not answer", () => {
    const key = connectFaultKeyOf("provider_off");
    expect(said(calsetupEn.calsetup as Tree, key)).toBe("This calendar provider is unavailable.");
    expect(said(calsetupDe.calsetup as Tree, key)).toBe("Dieser Kalenderanbieter ist nicht verfügbar.");
  });

  it("still says a timeout as the server not answering", () => {
    expect(connectFaultKeyOf("timeout")).toBe("fault.unreachable");
  });
});
