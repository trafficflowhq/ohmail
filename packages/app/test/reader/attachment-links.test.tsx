// @vitest-environment jsdom
import { Blob as FileBlob } from "node:buffer";
import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { FilePreview } from "../../src/reader/look/FilePreview.js";
import { TextProvider } from "../../src/text/index.js";
import { WORDS } from "./support/mail.js";

it("an attached list of links offers only its web destinations", async () => {
  const href = "https://example.test/invitation?one=two&room=blue";
  const blob = new FileBlob([`# A note\r\n${href}\r\nfile:///tmp\r\n`], { type: "text/uri-list" });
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
    expect((await view.findByRole("link")).getAttribute("href")).toBe(href);
  } finally {
    view.unmount();
  }
});
