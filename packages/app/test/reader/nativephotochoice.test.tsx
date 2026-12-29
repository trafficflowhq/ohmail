// @vitest-environment jsdom
/**
 * iPhone photos: the host's viewer lists the photo types the system opens (HEIC and HEIF). The tile takes the
 * host's answer for either outcome — a listed photo type the reader does not know still opens, and anything else saves.
 */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { ReaderFile, ReaderFiles, ReaderParts } from "../../src/reader/ports.js";
import { letter, mountReader } from "./support/mail.js";

afterEach(cleanup);

const file = (id: string, filename: string, mimeType: string): ReaderFile => ({
  id,
  filename,
  mimeType,
  sizeBytes: 2048,
  state: "idle",
  inline: false,
});

function strip(look: ReaderParts["look"]) {
  const saved: string[] = [];
  const files = {
    hold: () => () => {},
    itemsOf: () => ({
      state: "ready",
      items: [
        file("a1", "Photo.heic", "image/heic"),
        file("a2", "Portrait.heif", "image/heif"),
        file("a3", "page.html", "text/html"),
      ],
    }),
    open: (_m: string, id: string) => void saved.push(id),
    ensure: () => {},
    downloadAll: () => {},
    downloadingAll: () => false,
    cidImagesOf: () => new Map(),
    needCidImages: () => {},
  } as unknown as ReaderFiles;
  mountReader({ letters: [letter("m1")], open: "m1", lang: "en", parts: { files, look } });
  return saved;
}

function viewer() {
  const looked: string[] = [];
  const fn = Object.assign((_messageId: string, id: string) => void looked.push(id), {
    shows: (mime: string) => mime === "image/heic" || mime === "image/heif",
  });
  return { fn, looked };
}

it("opens the phone's photo types the host names, though the reader knows neither", () => {
  const { fn, looked } = viewer();
  const saved = strip(fn);
  fireEvent.click(screen.getAllByRole("button", { name: /Photo\.heic/ })[0]!);
  fireEvent.click(screen.getAllByRole("button", { name: /Portrait\.heif/ })[0]!);
  expect(looked).toEqual(["a1", "a2"]);
  expect(saved).toEqual([]);
});

it("saves the type the host's viewer does not open", () => {
  const { fn, looked } = viewer();
  const saved = strip(fn);
  fireEvent.click(screen.getAllByRole("button", { name: /page\.html/ })[0]!);
  expect(looked).toEqual([]);
  expect(saved).toEqual(["a3"]);
});
