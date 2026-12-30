/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import type { OhmailEngine } from "@ohmail/client-engine";
import { mailDocCacheFor, type MailDocInputs } from "../src/mail-doc-cache";
import { sanitizeMailHtml } from "../src/MessageBody";
import { setBodyWords, type BodyWords } from "../src/words";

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

/** German words for the link-title sentence, the shape the web shell's catalogue hands down. */
function germanWords(): BodyWords {
  return {
    locale: "de",
    translatorOf: (namespace) =>
      namespace === "bodyText"
        ? (key, values) => (key === "linkTitle" ? `Führt zu ${values?.host}` : "")
        : null,
  };
}

describe("where a link leads is said in the reader's language", () => {
  const letter = `<p><a href="https://shop.example/offers">Shop</a></p>`;

  it("the title of a sender-format link reads in the words of the reader", () => {
    setBodyWords(germanWords());
    expect(sanitizeMailHtml(letter).html).toContain('title="Führt zu shop.example"');
    setBodyWords({ locale: "en", translatorOf: () => null });
    expect(sanitizeMailHtml(letter).html).toContain('title="Goes to shop.example"');
  });

  it("the same letter built in English and then in German carries each language's sentence", () => {
    setBodyWords({ locale: "en", translatorOf: () => null });
    const englishDoc = sanitizeMailHtml(letter).html;
    setBodyWords(germanWords());
    const germanDoc = sanitizeMailHtml(letter).html;
    expect(englishDoc).toContain('title="Goes to shop.example"');
    expect(germanDoc).toContain('title="Führt zu shop.example"');
    expect(germanDoc).not.toContain("Goes to");
  });
});