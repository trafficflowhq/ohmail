// @vitest-environment jsdom
import { Blob as FileBlob } from "node:buffer";
import { render, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { FilePreview } from "../../src/reader/look/FilePreview.js";
import { TextProvider } from "../../src/text/index.js";
import { WORDS } from "./support/mail.js";

const NOTICE = "\n\n— preview truncated.";
const first = "https://example.test/a";
const last = "https://example.test/room/1";
const prefix = first + "\n" + "#".repeat(512 * 1024 - first.length - last.length - 2) + "\n" + last;

async function previewList(text: string) {
  const blob = new FileBlob([text], { type: "text/uri-list" });
  const item = {
    id: "links",
    mimeType: blob.type,
    filename: "meeting.uri",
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
    const hrefs = Array.from(pre?.querySelectorAll("a") ?? [], (link) => link.getAttribute("href"));
    return { hrefs, text: pre?.textContent ?? "" };
  } finally {
    view.unmount();
  }
}

it("a list cut inside its last link offers no partial destination", async () => {
  const { hrefs, text } = await previewList(prefix + "2\n");
  expect(hrefs).toEqual([first]);
  expect(text).toBe(prefix + NOTICE);
});

it("a list cut at a line break keeps every complete link", async () => {
  const { hrefs, text } = await previewList(prefix + "\nmore");
  expect(hrefs.includes(first)).toBe(true);
  expect(hrefs.includes(last)).toBe(true);
  expect(text.startsWith(prefix)).toBe(true);
});
