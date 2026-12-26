// @vitest-environment jsdom
import { Blob as FileBlob } from "node:buffer";
import { render, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { FilePreview } from "../../src/reader/look/FilePreview.js";
import { TextProvider } from "../../src/text/index.js";
import { WORDS } from "./support/mail.js";

// Written by code so no stray control character can sit in the source.
const REPLACEMENT = String.fromCodePoint(0xfffd);
const SMILE = "\u{1F600}";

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

it("utf-32 little-endian note reads the wide smile and the letter", async () => {
  const text = await previewBytes([0xff, 0xfe, 0x00, 0x00, 0x41, 0x00, 0x00, 0x00, 0x00, 0xf6, 0x01, 0x00]);
  expect(text).toBe(`A${SMILE}`);
});

it("utf-32 big-endian twin reads the same smile and letter", async () => {
  const text = await previewBytes([0x00, 0x00, 0xfe, 0xff, 0x00, 0x00, 0x00, 0x41, 0x00, 0x01, 0xf6, 0x00]);
  expect(text).toBe(`A${SMILE}`);
});

it("a lone surrogate half and a cut final unit each give one replacement", async () => {
  const text = await previewBytes([
    0xff, 0xfe, 0x00, 0x00, 0x00, 0xd8, 0x00, 0x00, 0x42, 0x00, 0x00, 0x00, 0xff,
  ]);
  expect(text).toBe(`${REPLACEMENT}B${REPLACEMENT}`);
});

it("utf-16 little-endian note still reads its letters", async () => {
  expect(await previewBytes([0xff, 0xfe, 0x41, 0x00])).toBe("A");
});
