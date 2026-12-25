import { useContext, useEffect, useMemo, useState, type RefObject } from "react";
import { fileLookOf } from "@ohmail/app-logic/reader";
import { saveBlob } from "@ohmail/app-logic/reader/attachments";
import { serverFileOf, sizeOfFile } from "@ohmail/app-logic/write/files";
import { NONE } from "../../host/index.js";
import { PdfLookContext } from "../../reader/look/FilePreview.js";
import type { ReaderFile, ReaderFiles } from "../../reader/ports.js";
import { attachmentBlob } from "../files/on-server.js";
import type { OutgoingSend } from "../ports.js";

type LocalFile = ReaderFile & { bytes: () => Blob | undefined };

function localFiles(
  attachments: OutgoingSend["attachments"],
  forwarded: OutgoingSend["forwarded"],
): LocalFile[] {
  const items: LocalFile[] = [];
  for (const file of attachments ?? []) {
    const metadataOnly = serverFileOf(file)?.here === false;
    const kind = fileLookOf(file.contentType);
    const type = kind === "image" || kind === "pdf" ? file.contentType : "application/octet-stream";
    let blob: Blob | undefined;
    items.push({
      id: String(items.length),
      filename: file.filename,
      mimeType: file.contentType,
      sizeBytes: sizeOfFile(file),
      inline: false,
      state: "ready",
      metadataOnly,
      bytes: () => (metadataOnly ? undefined : (blob ??= attachmentBlob(file, type))),
    });
  }
  for (const { blob, ...part } of forwarded ?? []) {
    items.push({ ...part, id: String(items.length), state: "ready", metadataOnly: !blob, bytes: () => blob });
  }
  return items;
}

const nothing = () => undefined;

export function useOutgoingFiles(
  { attachments, forwarded }: OutgoingSend,
  card: RefObject<HTMLElement | null>,
) {
  const usePdf = useContext(PdfLookContext);
  const items = useMemo(() => localFiles(attachments, forwarded), [attachments, forwarded]);
  const [urls, setUrls] = useState(new Map<LocalFile, string>());
  useEffect(() => {
    if (!items.length || typeof URL.createObjectURL !== "function") return;
    const next = new Map<LocalFile, string>();
    for (const item of items) {
      if (fileLookOf(item.mimeType) !== "image") continue;
      const blob = item.bytes();
      if (blob) next.set(item, URL.createObjectURL(blob));
    }
    setUrls(next);
    return () => {
      for (const url of next.values()) URL.revokeObjectURL?.(url);
    };
  }, [items]);
  const save = (item: LocalFile) => {
    const doc = card.current?.ownerDocument;
    const blob = item.bytes();
    if (doc && blob) saveBlob(blob, item.filename, doc);
  };
  const files: ReaderFiles = {
    hold: () => nothing,
    ensure: nothing,
    cidImagesOf: () => new Map(),
    needCidImages: nothing,
    itemsOf: () => ({ state: "ready", items: items.map((item) => ({ ...item, objectUrl: urls.get(item) })) }),
    blobOf: (_, id) => items[Number(id)]?.bytes(),
    open: (_, id) => save(items[Number(id)]!),
    downloadingAll: () => false,
    downloadAll: () => items.forEach(save),
  };
  return { files: items.length ? files : NONE, look: { usePdf } } as const;
}
