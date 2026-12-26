// @vitest-environment jsdom
/**
 * A HOST'S OWN LOOK AT A FILE. A host that looks at a file in a viewer of its own (the phone app: the system's viewer)
 * hands the reader a function, and may say which types that viewer opens. A press on a file of such a type is the
 * host's look; a file of any other type is saved, as on a host with no look at all.
 */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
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

function strip(look: ReaderParts["look"], lang: "en" | "de" = "en", over: Partial<ReaderFiles> = {}) {
  const saved: string[] = [];
  const files = {
    hold: () => () => {},
    itemsOf: () => ({
      state: "ready",
      items: [file("a1", "Plan.pdf", "application/pdf"), file("a2", "page.html", "text/html")],
    }),
    open: (_m: string, id: string) => void saved.push(id),
    ensure: () => {},
    downloadAll: () => {},
    downloadingAll: () => false,
    cidImagesOf: () => new Map(),
    needCidImages: () => {},
    ...over,
  } as unknown as ReaderFiles;
  mountReader({ letters: [letter("m1")], open: "m1", lang, parts: { files, look } });
  return saved;
}

it("looks through the host at a type its viewer opens, and saves any other type", () => {
  const looked: string[] = [];
  const look = Object.assign((messageId: string, id: string) => void looked.push(`${messageId} ${id}`), {
    shows: (mime: string) => mime === "application/pdf",
  });
  const saved = strip(look);
  fireEvent.click(screen.getAllByRole("button", { name: /Plan\.pdf/ })[0]!);
  fireEvent.click(screen.getAllByRole("button", { name: /page\.html/ })[0]!);
  expect(looked).toEqual(["m1 a1"]);
  expect(saved).toEqual(["a2"]);
});

it("opens the host's viewer through the door that brings the file first, where there is one", async () => {
  const order: string[] = [];
  const look = Object.assign(async (messageId: string, id: string) => order.push(`${messageId} ${id}`) > 0, {
    shows: () => true,
  });
  strip(look, "en", {
    show: async (messageId, id, viewer) => {
      order.push(`fetch ${messageId} ${id}`);
      return viewer();
    },
  });
  fireEvent.click(screen.getAllByRole("button", { name: /Plan\.pdf/ })[0]!);
  await vi.waitFor(() => expect(order).toEqual(["fetch m1 a1", "m1 a1"]));
});

it("CONTROL: a host look that names no types takes every file the reader can look at", () => {
  const looked: string[] = [];
  strip((messageId: string, id: string) => void looked.push(`${messageId} ${id}`));
  fireEvent.click(screen.getAllByRole("button", { name: /Plan\.pdf/ })[0]!);
  fireEvent.click(screen.getAllByRole("button", { name: /page\.html/ })[0]!);
  expect(looked).toEqual(["m1 a1", "m1 a2"]);
});

it.each([
  ["en", "This file could not be previewed.", "Save Plan.pdf"],
  ["de", "Die Vorschau für diese Datei konnte nicht geöffnet werden.", "Plan.pdf speichern"],
] as const)("offers Save when the viewer fails in %s", async (lang, sentence, save) => {
  const saved = strip(async () => false, lang);
  fireEvent.click(screen.getAllByRole("button", { name: /Plan\.pdf/ })[0]!);
  expect((await screen.findByText(sentence)).getAttribute("role")).toBe("status");
  expect(saved).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: save }));
  expect(saved).toEqual(["a1"]);
});
