/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import type { OhmailEngine } from "@ohmail/client-engine";
import { mailDocCacheFor, type MailDocInputs } from "../src/mail-doc-cache";
import { setBodyWords } from "../src/words";

/**
 * A kept document carries the words it was built with (a picture named "Picture" under English).
 * After a language switch, the same inputs must not serve the old wording: the kept document's key
 * carries the body's format locale.
 */

afterEach(() => setBodyWords(null));

const input: MailDocInputs = {
  messageId: "m",
  html: "<img>",
  proxied: false,
  imgSource: null,
  cidImages: undefined,
  loadPixels: false,
  hasText: false,
  darkWanted: false,
  forward: false,
  askInPage: false,
};

describe("the kept document and the body's language", () => {
  it("a document kept in English is not served after the body's words switched to German", () => {
    const cache = mailDocCacheFor<string>({} as OhmailEngine);
    try {
      setBodyWords({ locale: "en", translatorOf: () => null });
      cache.write(input, "Picture", 7);
      setBodyWords({ locale: "de", translatorOf: () => null });
      expect(cache.read(input)).toBeUndefined();
      cache.write(input, "Bild", 4);
      expect(cache.read(input)).toEqual({ value: "Bild" });
    } finally {
      setBodyWords(null);
    }
  });

  it("returning to the first language serves that language's document again", () => {
    const cache = mailDocCacheFor<string>({} as OhmailEngine);
    try {
      setBodyWords({ locale: "en", translatorOf: () => null });
      cache.write(input, "Picture", 7);
      setBodyWords({ locale: "de", translatorOf: () => null });
      cache.write(input, "Bild", 4);
      setBodyWords({ locale: "en", translatorOf: () => null });
      expect(cache.read(input)).toEqual({ value: "Picture" });
    } finally {
      setBodyWords(null);
    }
  });
});