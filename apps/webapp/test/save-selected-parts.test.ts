/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { OhmailEngine, type EngineAdapter, threadOf } from "@ohmail/client-engine";
import { useMessageAttachments } from "../app/shell/attachments.js";

/**
 * An OMITTED PART stays out of the browser's downloads. Download-all with `omit` listed
 * a.txt and b.txt, but the browser reread took everything `ready` — so a part loaded
 * earlier (a preview, an earlier press) that this press omitted was clicked into a
 * download too. The reread must stay within the ids the enumerate chose.
 */
(globalThis as unknown as { React: unknown }).React = React;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

function adapter(): EngineAdapter {
  return {
    sync: async () => ({ changes: [], cursor: "1", hasMore: false }) as never,
    mutate: async () => ({ changes: [], seq: null }),
    fetchBody: async () => null,
    listAttachments: async () => [
      { id: "omit", filename: "omit.txt", contentType: "text/plain", sizeBytes: 5, inline: false, messageId: "cedar" },
      { id: "att-a", filename: "a.txt", contentType: "text/plain", sizeBytes: 5, inline: false, messageId: "cedar" },
      { id: "att-b", filename: "b.txt", contentType: "text/plain", sizeBytes: 5, inline: false, messageId: "cedar" },
    ],
    fetchAttachment: async (id: string) => new Blob([id], { type: "text/plain" }),
    fetchAllAttachments: async () => new Blob(["PK"], { type: "application/zip" }),
  } as unknown as EngineAdapter;
}

let chrome: ReturnType<typeof useMessageAttachments>;
let failed = 0;
function Harness({ engine }: { engine: OhmailEngine }) {
  chrome = useMessageAttachments(engine, "cedar", {
    shell: "none",
    conversationOf: (id: string) => threadOf(engine.read(), id),
    onDownloadAllFailed: () => { failed += 1; },
  });
  return null;
}

const clicks: string[] = [];

let root: Root | null = null;
async function mount(): Promise<OhmailEngine> {
  const engine = new OhmailEngine({ adapter: adapter() });
  (globalThis.URL as unknown as { createObjectURL: () => string }).createObjectURL = () => "blob:ohmail/att";
  (globalThis.URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicks.push(this.download);
  });
  const el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => root!.render(h(Harness, { engine })));
  return engine;
}

async function untilReady(engine: OhmailEngine): Promise<void> {
  for (let i = 0; i < 40 && engine.attachmentsOf("cedar", { includeInlineParts: true }).state !== "ready"; i++) {
    await act(async () => { await Promise.resolve(); });
  }
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  clicks.length = 0;
  failed = 0;
  vi.restoreAllMocks();
});

describe("Download all keeps an omitted part out of the browser's downloads", () => {
  it("a part loaded before the press is not clicked when it is the omitted one", async () => {
    const engine = await mount();
    await untilReady(engine);
    await act(async () => { await engine.openAttachment("cedar", "omit"); });
    await act(async () => { chrome!.downloadAll("cedar", { includeInlineParts: true, omit: "omit" }); });
    await vi.waitFor(async () => {
      await act(async () => { await Promise.resolve(); });
      expect(clicks).toEqual(["a.txt", "b.txt"]);
      expect(chrome!.downloadingAll("cedar")).toBe(false);
    });
    expect(failed).toBe(0);
  });

  it("without an omission every listed part is clicked exactly once", async () => {
    const engine = await mount();
    await untilReady(engine);
    await act(async () => { chrome!.downloadAll("cedar", { includeInlineParts: true }); });
    await vi.waitFor(async () => {
      await act(async () => { await Promise.resolve(); });
      expect(clicks).toEqual(["omit.txt", "a.txt", "b.txt"]);
      expect(chrome!.downloadingAll("cedar")).toBe(false);
    });
    expect(failed).toBe(0);
  });
});