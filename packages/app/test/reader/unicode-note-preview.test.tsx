// @vitest-environment jsdom
import { Blob as FileBlob } from "node:buffer";
import { render, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { FilePreview } from "../../src/reader/look/FilePreview.js";
import { TextProvider } from "../../src/text/index.js";
import { WORDS } from "./support/mail.js";

const CAP = 512 * 1024;
const NOTICE = "\n\n— preview truncated.";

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

it("utf-16 little-endian note shows the letters, no marks", async () => {
  const text = await previewBytes([0xff, 0xfe, 0x41, 0x00, 0x42, 0x00]);
  expect(text).toBe("AB");
  expect(text).not.toContain("\u0000");
  expect(text).not.toContain("\uFEFF");
});

it("utf-16 big-endian twin shows the same letters", async () => {
  const text = await previewBytes([0xfe, 0xff, 0x00, 0x41, 0x00, 0x42]);
  expect(text).toBe("AB");
  expect(text).not.toContain("\u0000");
  expect(text).not.toContain("\uFEFF");
});

it("utf-16 little-endian note keeps a two-byte letter whole", async () => {
  expect(await previewBytes([0xff, 0xfe, 0x16, 0x04])).toBe("Ж");
});

it("utf-8 note with and without its mark reads the accent", async () => {
  const encoded = Array.from(new TextEncoder().encode("café"));
  expect(await previewBytes(encoded)).toBe("café");
  expect(await previewBytes([0xef, 0xbb, 0xbf, ...encoded])).toBe("café");
});

it("a utf-16 little-endian note past the cap cuts with the notice", async () => {
  const bytes: number[] = [0xff, 0xfe];
  for (let index = 0; index < CAP + 1; index += 1) {
    bytes.push(0x61, 0x00);
  }
  expect(await previewBytes(bytes)).toBe("a".repeat(CAP) + NOTICE);
});
