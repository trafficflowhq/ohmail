import { createContext, useEffect, useState, type ReactNode } from "react";
import { Button, Empty } from "@ohmail/ui/base";
import { QuickLook } from "@ohmail/ui/mail";
import { faultOf, fileLookOf, isComing, thumbnailOf } from "@ohmail/app-logic/reader";
import { useModalGate } from "@ohmail/app-logic/session/modal-gate";
import { linkedText } from "../../text/linked-text.js";
import { useText } from "../../text/index.js";
import type { ReaderFile } from "../ports.js";

export interface PdfPage {
  readonly page: number;
  readonly total: number;
  readonly step: (delta: number) => void;
  readonly content: ReactNode;
}

export type PdfLook = (blob: Blob | undefined) => PdfPage;
const noPdf: PdfLook = () => ({ page: 1, total: 0, step: () => {}, content: null });

/** The browser host's PDF renderer, shared with Write. */
export const PdfLookContext = createContext<PdfLook | null>(null);

const MAX_TEXT_CHARS = 512 * 1024;
type Way = { label: string; onPress: () => void; busy?: boolean };

interface PreviewProps {
  readonly item: ReaderFile;
  readonly facts: string;
  readonly blob: Blob | undefined;
  readonly usePdf: PdfLook | null;
  readonly onClose: () => void;
  readonly returnFocus?: () => HTMLElement | null;
  readonly download?: Way;
  readonly all?: Way;
  readonly step?: (delta: number) => void;
  readonly retry?: () => void;
}

/** UTF-32 has no decoder here; read whole units past the signature, mark the bad ones. */
function decodeWideText(view: DataView, little: boolean): string {
  let out = "";
  let offset = 4;
  for (; offset + 4 <= view.byteLength; offset += 4) {
    const value = view.getUint32(offset, little);
    out += value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff) ? "\uFFFD" : String.fromCodePoint(value);
  }
  return offset < view.byteLength ? out + "\uFFFD" : out;
}

/** Unmarked text only as UTF-16 when its first byte pairs are printable Latin-1 letters, tab or breaks. */
function unmarkedTextEncoding(bytes: Uint8Array): string {
  const wide = (little: boolean) => {
    for (let index = 0; index < 8; index += 1) {
      const high = little ? bytes[index * 2 + 1] : bytes[index * 2];
      const low = little ? bytes[index * 2] : bytes[index * 2 + 1];
      if (high !== 0 || !/[\t\r\n\x20-\x7e\xa0-\xff]/.test(String.fromCharCode(low))) return false;
    }
    return true;
  };
  const pairs = bytes.length >= 16 && bytes.length % 2 === 0;
  if (pairs && wide(true)) return "utf-16le";
  if (pairs && wide(false)) return "utf-16be";
  return "utf-8";
}

function TextPreview({ blob, download, list }: { blob: Blob; download: boolean; list: boolean }) {
  const t = useText("attachmentPreview");
  const [result, setResult] = useState<{ text: string; tail: string; truncated: boolean } | "failed" | null>(
    null,
  );
  useEffect(() => {
    let live = true;
    const bounded = blob.slice(0, MAX_TEXT_CHARS * 4);
    // Every text path follows its byte-order mark; UTF-32 before UTF-16. Unmarked plain
    // text reads as UTF-16 only when its first pairs look like plain letters, else strict
    // UTF-8, then windows-1252 for legacy notes; lists stay forgiving.
    const read = bounded.arrayBuffer().then((buffer) => {
      const bytes = new Uint8Array(buffer);
      const is32le = bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0x00 && bytes[3] === 0x00;
      const is32be = bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0xfe && bytes[3] === 0xff;
      if (is32le || is32be) return decodeWideText(new DataView(buffer), !is32be);
      if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(buffer);
      if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(buffer);
      const marked = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
      if (!list && !marked) {
        try {
          // Stream true tolerates an incomplete final sequence when the byte cap cut it.
          return new TextDecoder(unmarkedTextEncoding(bytes), { fatal: true }).decode(buffer, {
            stream: blob.size > bounded.size,
          });
        } catch {
          try {
            return new TextDecoder("windows-1252").decode(buffer);
          } catch {
            return new TextDecoder("utf-8").decode(buffer);
          }
        }
      }
      return new TextDecoder("utf-8").decode(buffer);
    });
    void read.then(
      (text) => {
        if (!live) return;
        // Drop a lone high surrogate so the cut never ends in half a character.
        const cut = text.slice(0, MAX_TEXT_CHARS).replace(/[\uD800-\uDBFF]$/, "");
        let tail = "";
        // A list cut inside one destination would link a wrong prefix; keep the fragment out.
        const boundary = text[cut.length];
        // A cut at the byte cap can end mid-link with nothing left to inspect.
        const cutInsideLink = boundary === undefined ? blob.size > bounded.size : /\S/.test(boundary);
        if (list && cut.length > 0 && cutInsideLink && /\S/.test(cut[cut.length - 1])) {
          let end = cut.length;
          while (end > 0 && /\S/.test(cut[end - 1])) end -= 1;
          tail = cut.slice(end);
        }
        setResult({
          text: tail === "" ? cut : cut.slice(0, cut.length - tail.length),
          tail,
          truncated: text.length > MAX_TEXT_CHARS || blob.size > MAX_TEXT_CHARS * 4,
        });
      },
      () => {
        if (live) setResult("failed");
      },
    );
    return () => {
      live = false;
    };
  }, [blob, list]);
  if (result === null) return <p role="status">{t("rendering")}</p>;
  if (result === "failed") return <p role="status">{t("noPreviewTitle")}</p>;
  return (
    <pre data-file-text="">
      {list ? linkedText(result.text, true) : result.text}
      {result.tail}
      {result.truncated ? `\n\n${download ? t("textTruncated") : t("textTruncatedHere")}` : null}
    </pre>
  );
}

function PreviewContent({ item, blob, retry, download }: PreviewProps) {
  const t = useText("attachmentPreview");
  const attachment = useText("attachments");
  const kind = fileLookOf(item.mimeType);
  if (item.reasking)
    return <p role="status">{attachment("faultWillRetry", { reason: attachment(faultOf(item).key) })}</p>;
  if (item.state === "failed") {
    return (
      <div>
        <p role="status">{attachment(faultOf(item).key)}</p>
        {retry && faultOf(item).way === "retry" ? (
          <Button kind="two" size="s" onPress={retry}>
            {t("retry")}
          </Button>
        ) : null}
      </div>
    );
  }
  if (kind === "other") return <p role="status">{t("noPreviewTitle")}</p>;
  if (item.state === "too_large" || item.previewTooLarge) {
    return (
      <div role="status">
        <Empty label={t("tooLargeTitle")} line={t("textTooLargeDetail")} />
      </div>
    );
  }
  if (item.state !== "ready") return <p role="status">{t("fetching")}</p>;
  const picture = thumbnailOf(item);
  if (picture) return <img src={picture} alt={item.filename} />;
  if (kind === "text" && blob)
    return <TextPreview blob={blob} download={download !== undefined} list={isLinkList(item)} />;
  return <p role="status">{t("noPreviewTitle")}</p>;
}

export const isLinkList = (item: ReaderFile) =>
  (item.mimeType.split(";")[0] ?? "").trim().toLowerCase() === "text/uri-list";

/** The same modal for the reader's held bytes and the exact bytes on the draft. */
export function FilePreview(props: PreviewProps) {
  const { item, blob, usePdf, facts, onClose, returnFocus, all, step } = props;
  const fault = item.state === "failed" && !isComing(item) ? faultOf(item) : undefined;
  const download = fault?.key === "faultGone" && fault.way === null ? undefined : props.download;
  const t = useText("attachmentPreview");
  useModalGate(true);
  const kind = fileLookOf(item.mimeType);
  const show = (content: ReactNode, page?: PdfPage) => {
    const paging = page !== undefined && page.total > 1;
    return (
      <QuickLook
        open
        portal
        onClose={onClose}
        returnFocus={returnFocus}
        label={t("ariaLabel")}
        name={item.filename}
        kind={kind}
        facts={facts}
        pageCount={page?.total ? t("page", { page: page.page, total: page.total }) : undefined}
        download={download}
        all={all}
        close={{ label: t("close") }}
        prev={step ? { label: t("prevAttachment"), onPress: () => step(-1) } : undefined}
        next={step ? { label: t("nextAttachment"), onPress: () => step(1) } : undefined}
        pages={
          paging
            ? {
                up: { label: t("prevPage"), end: page.page === 1, onPress: () => page.step(-1) },
                down: { label: t("nextPage"), end: page.page === page.total, onPress: () => page.step(1) },
              }
            : undefined
        }
        hints={[
          { label: t("close"), keys: ["Space", "Esc"] },
          ...(step ? [{ label: t("move"), keys: ["←", "→"] }] : []),
          ...(paging ? [{ label: t("pageHint"), keys: ["↑", "↓"] }] : []),
        ]}
      >
        {content}
      </QuickLook>
    );
  };
  const pdfBlob = kind === "pdf" && item.state === "ready" ? blob : undefined;
  const useHostPdf = usePdf ?? noPdf;
  const pdf = useHostPdf(pdfBlob);
  return pdfBlob && usePdf ? show(pdf.content, pdf) : show(<PreviewContent key={item.id} {...props} />);
}
