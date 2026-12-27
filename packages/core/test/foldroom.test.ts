/**
 * Folded image payloads that each fit alone can still fill the storage limit together. The first
 * rescue pass leaves a folded payload whose first run is under the strip minimum, so without a
 * second chance both cases below ended in truncation and lost everything after the picture.
 */
import { expect, it } from "vitest";
import {
  HTML_TRUNCATION_MARKER,
  STRIPPED_DATA_URI,
  prepareHtmlForStorage,
} from "../src/html-storage.js";

/** An image tag whose base64 payload is folded across lines, each line short like a MIME fold. */
const tag = `<img src="data:image/png;base64,${Array(1800)
  .fill("A".repeat(76))
  .join("\r\n")}">`;

it("keeps the words after the gate when two folded tags fill the cap together", () => {
  const out = prepareHtmlForStorage(tag + tag + "Gate 7");
  expect(out).not.toBeNull();
  expect(out!.split(STRIPPED_DATA_URI).length - 1).toBe(2);
  expect(out!.match(/src="[^"]*"/g)).toEqual([
    `src="${STRIPPED_DATA_URI}"`,
    `src="${STRIPPED_DATA_URI}"`,
  ]);
  expect(out).not.toContain(";base64,");
  expect(out).not.toContain(HTML_TRUNCATION_MARKER);
  expect(out!.endsWith("Gate 7")).toBe(true);
});

it("keeps the words after the gate when one tag plus wide text fills the cap", () => {
  const out = prepareHtmlForStorage(tag + "界".repeat(43000) + "Gate 7");
  expect(out).not.toBeNull();
  expect(out!.split(STRIPPED_DATA_URI).length - 1).toBe(1);
  expect(out!.endsWith("Gate 7")).toBe(true);
  expect(out).not.toContain(HTML_TRUNCATION_MARKER);
});

it("leaves a folded tag that fits the cap byte-for-byte alone", () => {
  const input = tag + "Gate 7";
  expect(prepareHtmlForStorage(input)).toBe(input);
});