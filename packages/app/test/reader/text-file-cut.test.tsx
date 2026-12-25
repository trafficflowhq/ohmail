// @vitest-environment jsdom
import { Blob as FileBlob } from "node:buffer";
import { render, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { FilePreview } from "../../src/reader/look/FilePreview.js";
import { TextProvider } from "../../src/text/index.js";
import { WORDS } from "./support/mail.js";

const CAP = 512 * 1024;
const NOTICE = "\n\n— preview truncated.";

async function previewText(text: string): Promise<string> {
  const blob = new FileBlob([text], { type: "text/plain" });
  const item = {
    id: "notes",
    mimeType: blob.type,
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

it("a cut at the cap leaves the last whole character out", async () => {
  const text = "a".repeat(CAP - 1) + "🚲x";
  expect(await previewText(text)).toBe("a".repeat(CAP - 1) + NOTICE);
});

it("a file that fits the cap keeps every character", async () => {
  const text = "a".repeat(CAP - 2) + "🚲";
  expect(await previewText(text)).toBe(text);
});

it("plain text past the cap keeps exactly the cap", async () => {
  expect(await previewText("a".repeat(CAP + 1))).toBe("a".repeat(CAP) + NOTICE);
});
