// @vitest-environment jsdom
import { Blob as FileBlob } from "node:buffer";
import { render, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { FilePreview } from "../../src/reader/look/FilePreview.js";
import { TextProvider } from "../../src/text/index.js";
import { WORDS } from "./support/mail.js";

const SOURCE = "Rechnung\tGröße\r\nNord\t25 €";

async function previewBytes(bytes: number[], type = "text/plain"): Promise<string> {
  const blob = new FileBlob([new Uint8Array(bytes)], { type });
  const item = {
    id: "notes",
    mimeType: type,
    filename: "notes.txt",
    state: "ready" as const,
    sizeBytes: blob.size,
    inline: false,
  };
  const view = render(
    <TextProvider locale="en" messages={WORDS.en} timeZone="Europe/Zurich">
      <FilePreview item={item} blob={blob as unknown as Blob} usePdf={null} facts="" onClose={() => {}} />
    </TextProvider>,
  );
  try {
    await waitFor(() => {
      expect(document.querySelector("pre[data-file-text]")).not.toBeNull();
    });
    const pre = document.querySelector("pre[data-file-text]");
    return pre?.textContent ?? "";
  } finally {
    view.unmount();
  }
}

it("an unmarked utf-16 little-endian export keeps its letters and amount", async () => {
  const bytes = Array.from(Buffer.from(SOURCE, "utf16le"));
  expect(await previewBytes(bytes)).toBe(SOURCE);
});

it("the unmarked utf-16 big-endian twin of the export keeps its letters and amount", async () => {
  const bytes = Array.from(Buffer.from(SOURCE, "utf16le").swap16());
  expect(await previewBytes(bytes)).toBe(SOURCE);
});

it("the same export as utf-8 stays exact", async () => {
  const bytes = Array.from(new TextEncoder().encode(SOURCE));
  expect(await previewBytes(bytes)).toBe(SOURCE);
});
