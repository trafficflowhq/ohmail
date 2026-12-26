// @vitest-environment jsdom
import { Blob as FileBlob } from "node:buffer";
import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { FilePreview } from "../../src/reader/look/FilePreview.js";
import { TextProvider } from "../../src/text/index.js";
import { WORDS } from "./support/mail.js";

const href = "https://example.test/invitation?one=two&room=blue";
const bytes = [`# A note\r\n${href}\r\nfile:///tmp\r\n`];

function renderPreview(mimeType: string) {
  const blob = new FileBlob(bytes, { type: "text/uri-list" });
  const item = {
    id: "links",
    mimeType,
    filename: "meeting.uri",
    state: "ready" as const,
    sizeBytes: blob.size,
    inline: false,
  };
  return render(
    <TextProvider locale="en" messages={WORDS.en} timeZone="Europe/Zurich">
      <FilePreview item={item} blob={blob as unknown as Blob} usePdf={null} facts="" onClose={() => {}} />
    </TextProvider>,
  );
}

function waitUntilPainted(view: ReturnType<typeof render>) {
  return vi.waitFor(() => {
    expect(view.container.querySelector("pre[data-file-text]")).not.toBeNull();
  });
}

it("a link list whose type carries a charset parameter still offers its web destination", async () => {
  const view = renderPreview("Text/URI-List ; charset=utf-8");
  try {
    await waitUntilPainted(view);
    const links = view.container.querySelectorAll("a");
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toBe(href);
  } finally {
    view.unmount();
  }
});

it("a lookalike type stays plain text with the destination as words", async () => {
  const view = renderPreview("text/uri-list-extra; charset=utf-8");
  try {
    await waitUntilPainted(view);
    expect(view.container.querySelector("pre[data-file-text]")?.textContent).toContain(href);
    expect(view.container.querySelectorAll("a")).toHaveLength(0);
  } finally {
    view.unmount();
  }
});
