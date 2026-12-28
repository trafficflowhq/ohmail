// @vitest-environment jsdom
import { Blob as FileBlob } from "node:buffer";
import { render, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { FilePreview } from "../../src/reader/look/FilePreview.js";
import { TextProvider } from "../../src/text/index.js";
import { WORDS } from "./support/mail.js";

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

it("unmarked windows-1252 note shows the umlauts and the euro", async () => {
  expect(await previewBytes([71, 114, 252, 223, 101, 32, 128])).toBe("Gr\u00fc\u00dfe \u20ac");
});

it("unmarked windows-1252 note shows the accent", async () => {
  expect(await previewBytes([67, 97, 102, 233])).toBe("Caf\u00e9");
});

it("valid unmarked utf-8 note keeps the accent", async () => {
  expect(await previewBytes([67, 97, 102, 195, 169])).toBe("Caf\u00e9");
});

it("a note marked as utf-8 stays utf-8 when its last character is cut off", async () => {
  expect(await previewBytes([239, 187, 191, 67, 97, 102, 195, 169, 226, 130])).toBe("Caf\u00e9\ufffd");
});
