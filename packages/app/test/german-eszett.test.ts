import { expect, it } from "vitest";

/** German writes ß where it belongs ("Schließen", "Größe", "heißt"), as the rest of the app does, never "ss". */
const CATALOGUES = import.meta.glob<Record<string, unknown>>("../messages/*.de.json", {
  eager: true,
  import: "default",
});
const SWISS =
  /\b(\w*schliess\w*|Schliess\w*|Grösse\w*|grösse\w*|heiss\w*|Strasse\w*|gemäss|regelmässig\w*)\b/u;

function lines(value: unknown, path: string, out: string[]): string[] {
  if (typeof value === "string") {
    if (SWISS.test(value)) out.push(`${path}: ${value}`);
  } else if (value && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) lines(inner, `${path}.${key}`, out);
  }
  return out;
}

it("German writes ß, not ss, in every catalogue", () => {
  const files = Object.entries(CATALOGUES);
  expect(files.length).toBeGreaterThan(30);
  expect(files.flatMap(([file, words]) => lines(words, file, []))).toEqual([]);
});
