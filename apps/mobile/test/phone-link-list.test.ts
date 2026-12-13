/** @vitest-environment jsdom */
import { Blob as FileBlob } from "node:buffer";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ReaderFiles } from "../../../packages/app/src/reader/ports.js";
import { letter, mountReader } from "../../../packages/app/test/reader/support/mail.js";
import { phoneLook } from "../web/src/file-shell";

it("opens an attached list in the reader and asks the phone only for the chosen link", async () => {
  const href = "https://example.test/meeting?room=blue";
  const blob = new FileBlob([href], { type: "text/uri-list" });
  const item = { id: "links", filename: "meeting.uri", mimeType: blob.type, sizeBytes: blob.size, inline: false, state: "ready" };
  const request = vi.fn();
  const files = {
    hold: () => () => {}, itemsOf: () => ({ state: "ready", items: [item] }),
    blobOf: () => blob, open: vi.fn(), ensure: vi.fn(), cidImagesOf: () => new Map(), needCidImages: () => {},
  };
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  try {
    mountReader({ letters: [letter("letter")], open: "letter", parts: {
      look: phoneLook({ request }, "scope"), files: files as unknown as ReaderFiles,
    } });
    fireEvent.click(screen.getAllByRole("button", { name: /meeting\.uri/ })[0]!);
    expect(files.open).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("link", { name: href }));
    expect(open.mock.calls.map(([url]) => url)).toEqual([href]);
  } finally {
    open.mockRestore();
    cleanup();
  }
});
