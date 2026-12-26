import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import settingsEn from "../../messages/settings.en.json" with { type: "json" };
import settingsDe from "../../messages/settings.de.json" with { type: "json" };

const en = createTranslator({ locale: "en", namespace: "rules", messages: settingsEn });
const de = createTranslator({ locale: "de", namespace: "rules", messages: settingsDe });

describe("the walk toast counts its earlier letters in words", () => {
  it("names one earlier match in the singular in both languages", () => {
    expect(en("toastRetargetedWalk", { place: "News", count: 1 })).toBe(
      "New matches go to News. Moving 1 earlier match too.",
    );
    expect(de("toastRetargetedWalk", { place: "News", count: 1 })).toBe(
      "Neue Treffer landen in News. 1 früherer Treffer folgt.",
    );
  });

  it("keeps the first sentence and the plural endings for more than one", () => {
    expect(en("toastRetargetedWalk", { place: "News", count: 2 })).toBe(
      "New matches go to News. Moving 2 earlier matches too.",
    );
    expect(de("toastRetargetedWalk", { place: "News", count: 2 })).toBe(
      "Neue Treffer landen in News. 2 frühere Treffer folgen.",
    );
  });
});
