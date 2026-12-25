// @vitest-environment jsdom
/**
 * THE SAME SIZE IN BOTH LANGUAGES. The reader's file tiles must print the shared formatter's size: German shows
 * "18,2 MB" for 18,200,000 bytes where the reader's own old formatter rounded to "18 MB".
 */
import { cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { ReaderFile, ReaderFiles, ReaderParts } from "../../src/reader/ports.js";
import { letter, mountReader } from "./support/mail.js";

afterEach(cleanup);

const file = (id: string, filename: string, mimeType: string, sizeBytes: number): ReaderFile => ({
  id,
  filename,
  mimeType,
  sizeBytes,
  state: "idle",
  inline: false,
});

function strip(items: ReaderFile[], lang: "en" | "de" = "en") {
  const files = {
    hold: () => () => {},
    itemsOf: () => ({ state: "ready", items }),
    open: () => {},
    ensure: () => {},
    downloadAll: () => {},
    downloadingAll: () => false,
    cidImagesOf: () => new Map(),
    needCidImages: () => {},
  } as unknown as ReaderFiles;
  mountReader({
    letters: [letter("m1")],
    open: "m1",
    lang,
    parts: { files, look: (() => {}) as ReaderParts["look"] },
  });
}

const twoFiles = (lang: "en" | "de"): string => {
  strip(
    [
      file("first", "plan.pdf", "application/pdf", 18200000),
      file("second", "picture.jpg", "image/jpeg", 1500000),
    ],
    lang,
  );
  return document.body.textContent ?? "";
};

it("names eighteen million two hundred thousand bytes 18.2 MB in English", () => {
  const shown = twoFiles("en");
  expect(shown).toContain("18.2 MB");
  expect(shown).toContain("1.5 MB");
});

it("names the same bytes 18,2 MB in German", () => {
  const shown = twoFiles("de");
  expect(shown).toContain("18,2 MB");
  expect(shown).toContain("1,5 MB");
});

it("adds the two files to 19.7 MB in the same render", () => {
  expect(twoFiles("en")).toContain("19.7 MB");
  expect(twoFiles("de")).toContain("19,7 MB");
});

it("keeps a small file whole and rounds the big one to whole megabytes", () => {
  strip([
    file("first", "note.txt", "text/plain", 512),
    file("second", "album.zip", "application/zip", 101300000),
  ]);
  const shown = document.body.textContent ?? "";
  expect(shown).toContain("512 B");
  expect(shown).toContain("101 MB");
});
