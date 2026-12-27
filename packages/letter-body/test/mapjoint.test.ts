import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

/** One place run over the whole input, at its first character, asked of the map as it was written. */
function address(text: string): void {
  const runs = contactRuns(text);
  expect(runs, text).toHaveLength(1);
  expect(runs[0]!.kind).toBe("place");
  expect(runs[0]!.at).toBe(0);
  expect(runs[0]!.text).toBe(text);
  expect(new URL(runs[0]!.href).searchParams.get("query")).toBe(text);
}

it("opens the whole street and town from mail that hyphenates without breaking", () => {
  address("Karl‑Meyerweg 7, 8000 Zürich");
  address("Rue Jean‐Moulin 5, 1000 Lausanne");
  address("Marktweg 7, 82467 Garmisch‑Partenkirchen");
});

it("keeps the street held together by the ordinary hyphen as before", () => {
  address("Karl-Meyerweg 7, 8000 Zürich");
});