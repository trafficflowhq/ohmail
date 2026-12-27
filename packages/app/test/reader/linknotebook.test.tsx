// @vitest-environment jsdom
import { Blob as FileBlob } from "node:buffer";
import { render, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { FilePreview } from "../../src/reader/look/FilePreview.js";
import { TextProvider } from "../../src/text/index.js";
import { WORDS } from "./support/mail.js";

const NOTICE = "\n\n— preview truncated.";

async function readList(blob: Blob) {
  const item = {
    id: "links",
    mimeType: "text/uri-list",
    filename: "meeting.uri",
    state: "ready" as const,
    sizeBytes: blob.size,
    inline: false,
  };
  const view = render(
    <TextProvider locale="en" messages={WORDS.en} timeZone="Europe/Zurich">
      <FilePreview item={item} blob={blob} usePdf={null} facts="" onClose={() => {}} />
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

it("a utf-16 list shows its note and its one destination", async () => {
  const source = "\uFEFF# Büro\r\nhttps://example.test/room\r\n";
  const blob = new FileBlob([Buffer.from(source, "utf16le")], { type: "text/uri-list" });
  const { hrefs, text } = await readList(blob);
  expect(text).toContain("Büro");
  expect(text).not.toContain("\u0000");
  expect(text).not.toContain("\uFFFD");
  expect(hrefs).toEqual(["https://example.test/room"]);
});

it("a utf-32 list cut inside its last destination stays plain text", async () => {
  const units = new Uint32Array(524289).fill(35);
  units[0] = 0xfeff;
  const end = "\nhttps://example.test/room12";
  for (let index = 0; index < end.length; index += 1) {
    units[units.length - end.length + index] = end.codePointAt(index) ?? 32;
  }
  const blob = new FileBlob([units], { type: "text/uri-list" });
  const { hrefs, text } = await readList(blob);
  expect(hrefs).toEqual([]);
  expect(text.endsWith("room1" + NOTICE)).toBe(true);
});
