import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import en from "../../messages/calendar.en.json";
import de from "../../messages/calendar.de.json";
import { letterLabel } from "../../src/calendar/letter-label.js";
import type { Text } from "../../src/text/index.js";

describe("the open-letter button keeps a name when the subject draws no words", () => {
  const english = createTranslator({ locale: "en", namespace: "calendar", messages: en }) as Text;
  const german = createTranslator({ locale: "de", namespace: "calendar", messages: de }) as Text;

  it("names the button for a lone zero-width space", () => {
    expect(letterLabel("\u200b", english)).toBe("Open the letter");
  });

  it("names the button for a space wrapped in direction marks", () => {
    expect(letterLabel(" \u200e\u200f ", german)).toBe("Mail öffnen");
  });

  it("keeps a subject with words byte for byte", () => {
    expect(letterLabel(" Cafe\u0301 ", english)).toBe(" Cafe\u0301 ");
  });
});
