/** @vitest-environment jsdom */
import { resolveObjectURL } from "node:buffer";
import { URL as NodeURL } from "node:url";
import { render, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { OhmailEngine } from "@ohmail/client-engine";
import { useMessageAttachments } from "@ohmail/app-logic/reader/attachments";
import { letterPictures } from "@ohmail/app-logic/reader/letter-seams";
import { MessageBody } from "@ohmail/letter-body";
import { BearerManager } from "../../apps/paired-page/src/bearer";
import { createHostClientEngine } from "../../apps/paired-page/src/host-engine";

const picture = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const remote = "https://pictures.example.test/banner.png";
const letter = `<table width="600"><tr><td><p>A letter with pictures.</p>
  <img src="cid:photo" alt="Attached photo"><img src="${remote}" alt="Remote banner" width="300" height="200">
  </td></tr></table>`;

function Reader({ engine, messageId }: { engine: OhmailEngine; messageId: string | null }) {
  const attachments = useMessageAttachments(engine, messageId, {
    shell: "none",
    conversationOf: () => [],
    onDownloadAllFailed: () => {},
  });
  return (
    messageId && (
      <MessageBody
        owner={null}
        messageId={messageId}
        text="A letter with pictures."
        html={letter}
        {...letterPictures({ id: messageId }, false, "none", attachments ?? "none", true, true, true)}
      />
    )
  );
}

it("draws a paired letter's CID by object URL, blocks the remote image, and revokes the URL on close", async () => {
  const bearer = new BearerManager({
    storage: localStorage,
    fetchImpl: async (url) => {
      if (url === "/messages/letter/attachments") {
        return Response.json({
          items: [
            {
              id: "photo",
              filename: "photo.png",
              contentType: "image/png",
              sizeBytes: picture.length,
              inline: true,
              contentId: "photo",
              messageId: "letter",
            },
          ],
        });
      }
      if (url === "/attachments/photo")
        return new Response(picture, { headers: { "content-type": "image/png" } });
      return new Response(null, { status: 404 });
    },
  });
  const engine = createHostClientEngine(bearer, { scope: null, factory: null });
  vi.stubGlobal("URL", NodeURL);
  const reader = render(<Reader engine={engine} messageId="letter" />);
  try {
    const { srcdoc, frame, url } = await waitFor(() => {
      const srcdoc = reader.container.querySelector("iframe")?.getAttribute("srcdoc");
      expect(srcdoc).toBeTruthy();
      const frame = new DOMParser().parseFromString(srcdoc!, "text/html");
      const url = frame.querySelector('img[alt="Attached photo"]')?.getAttribute("src");
      expect(url).toMatch(/^blob:/);
      return { srcdoc, frame, url: url! };
    });
    expect(resolveObjectURL(url)?.size).toBe(picture.length);
    expect(frame.querySelector('img[alt="Remote banner"]')?.getAttribute("data-ohmail-blocked")).toBe("1");
    expect(srcdoc).not.toContain(remote);

    reader.rerender(<Reader engine={engine} messageId={null} />);
    expect(resolveObjectURL(url)).toBeUndefined();
    expect(engine.inlineImagesOf("letter").size).toBe(0);
  } finally {
    reader.unmount();
    engine.releaseAllAttachments();
    vi.unstubAllGlobals();
  }
});
