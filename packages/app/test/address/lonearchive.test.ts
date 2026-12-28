/** @vitest-environment jsdom */
/** With one archive result left, the scope words say "the first result", not "the first 1". */
import { createTranslator } from "use-intl/core";
import { expect, it } from "vitest";
import addressDe from "../../messages/address.de.json" with { type: "json" };
import addressEn from "../../messages/address.en.json" with { type: "json" };

type Lang = "en" | "de";
const WORDS: Readonly<Record<Lang, object>> = { en: addressEn, de: addressDe };

/** A sentence by its key, as a reader of that language says it. */
function said(key: string, values: Record<string, number>, lang: Lang): string {
  const t = createTranslator({
    locale: lang,
    messages: WORDS[lang] as Parameters<typeof createTranslator>[0]["messages"],
    namespace: "address.archive" as never,
    timeZone: "Europe/Zurich",
    onError: () => {},
    getMessageFallback: () => "",
  }) as unknown as (key: string, values: Record<string, number>) => string;
  const text = t(key, values);
  if (text === "") throw new Error(`no sentence address.archive.${key} in ${lang}`);
  return text;
}

it("the shown words take the singular when one result is left", () => {
  expect(said("shown", { shown: 1 }, "en")).toBe("showing the first result");
  expect(said("shown", { shown: 2 }, "en")).toBe("showing the first 2");
  expect(said("shown", { shown: 1 }, "de")).toBe("der erste Treffer wird gezeigt");
  expect(said("shown", { shown: 2 }, "de")).toBe("die ersten 2 werden gezeigt");
});

it("the filter words take the singular when one result is left", () => {
  expect(said("filteredLimit", { shown: 1 }, "en")).toBe("Only the first archive result was searched.");
  expect(said("filteredLimit", { shown: 2 }, "en")).toBe("Only the first 2 archive results were searched.");
  expect(said("filteredLimit", { shown: 1 }, "de")).toBe("Nur der erste Archivtreffer wurde durchsucht.");
  expect(said("filteredLimit", { shown: 2 }, "de")).toBe("Nur die ersten 2 Archivtreffer wurden durchsucht.");
});
