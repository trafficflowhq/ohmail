/**
 * THE FILES THAT GO WITH A FORWARD, under their heading: a tile each (the ones a person may take off say so), the
 * line that says what goes, and, once a press was refused, why. The plan is the composition's; every sentence key
 * it can name is read here by a literal key, and a key without a sentence is one the heading and the tiles already say.
 */
import { useContext, useEffect, useState, type ReactNode } from "react";
import { fileLookOf } from "@ohmail/app-logic/reader";
import { DoorsContext } from "@ohmail/app-logic/reader/doors";
import { Files, FileTile, SendStatus, type FileTileProps } from "@ohmail/ui/mail";
import { MailRowMenu, type MenuTarget } from "../../place-list/MailRowMenu.js";
import { useText, type Text } from "../../text/index.js";
import { LetterPreview } from "../../reader/files/Files.js";
import { PdfLookContext } from "../../reader/look/FilePreview.js";
import type { ReaderFile, ReaderFiles } from "../../reader/ports.js";
import { useWriteBeside } from "../above.js";
import type { ForwardLineKey, WriteForwardFiles } from "../ports.js";
import { kindOf } from "./kind.js";

type Values = Record<string, string>;

export function forwardWords(
  t: Text,
  line: ForwardLineKey,
  size: (bytes: number) => string,
): string | undefined {
  const v: Values = {};
  for (const [k, n] of Object.entries(line.bytes ?? {})) v[k] = size(n);
  switch (line.key) {
    case "forwardFilesReading":
      return t("forwarded.reading");
    case "forwardFilesTooLarge":
      return t("forwarded.tooLarge", v);
    case "forwardFilesTotalTooLarge":
      return t("forwarded.totalTooLarge", v);
    case "forwardFilesUnreadAllGo":
      return t("forwarded.allGo");
    case "forwardFilesUnreadKept":
      return t("forwarded.keptGo");
    case "forwardFilesUnreadRemovedGo":
    case "forwardFilesRemovedGo":
      return t("forwarded.removedGo");
    default:
      return undefined;
  }
}

export interface ForwardedView {
  /** The composer's `forwarded` slot, or undefined when the original has no file. */
  readonly forwarded: { heading: string; files: ReactNode } | undefined;
  /** Why a press was refused over these files, said over the foot; or null. */
  readonly refusal: string | null;
}

export function useForwarded(
  plan: WriteForwardFiles | null,
  locked: boolean,
  messageId: string | null,
): ForwardedView {
  const t = useText("write");
  const facts = useText("attachments");
  const { size } = useWriteBeside();
  const files = useContext(DoorsContext)?.files;
  const usePdf = useContext(PdfLookContext);
  const hold = files?.hold;
  const original = plan === null ? null : messageId;
  useEffect(() => (original && hold ? hold(original) : undefined), [original, hold]);
  if (plan === null) return { forwarded: undefined, refusal: null };
  const { rows, line, refusal } = plan.plan;
  const said = plan.said && refusal !== null ? (forwardWords(t, refusal, size) ?? null) : null;
  // What goes is said where the tiles do not show it; the heading already counts the ones they do.
  const summary = line === null ? undefined : forwardWords(t, line, size);
  if (rows.length === 0 && summary === undefined) return { forwarded: undefined, refusal: said };
  const list = original && files ? files.itemsOf(original, { includeInlineParts: true }) : null;
  const previewable = new Map(
    list?.state === "ready"
      ? list.items
          .filter((item) => {
            const kind = fileLookOf(item.mimeType);
            return kind === "image" || kind === "text" || (kind === "pdf" && usePdf !== null);
          })
          .map((item) => [item.id, item])
      : [],
  );
  return {
    forwarded: {
      // The tiles scroll in a low box, so several files are counted as the letter itself counts them.
      heading:
        rows.length > 1
          ? `${t("forwarded.head")} · ${facts("count", {
              count: rows.length,
              size: size(rows.reduce((sum, row) => sum + row.sizeBytes, 0)),
            })}`
          : t("forwarded.head"),
      files: (
        <Files summary={summary}>
          {rows.map((row) => {
            const item = previewable.get(row.id);
            return (
              <ForwardedTile
                key={`${original}:${row.id}`}
                preview={original && files && item ? { messageId: original, item, files } : undefined}
                usePdf={usePdf}
                kind={kindOf(row.filename)}
                name={row.inline ? t("forwarded.embedded", { filename: row.filename }) : row.filename}
                size={size(row.sizeBytes)}
                off={
                  row.removable && !locked
                    ? {
                        label: t("files.remove", { filename: row.filename }),
                        onPress: () => plan.onRemove(row.id),
                      }
                    : undefined
                }
              />
            );
          })}
        </Files>
      ),
    },
    refusal: said,
  };
}

function ForwardedTile({
  off,
  preview,
  usePdf,
  ...props
}: FileTileProps & {
  preview?: { messageId: string; item: ReaderFile; files: ReaderFiles };
  usePdf: React.ContextType<typeof PdfLookContext>;
}) {
  const t = useText("attachments");
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const remove = off?.onPress;
  const label = preview ? t("preview", { name: preview.item.filename }) : undefined;
  return (
    <>
      <FileTile
        {...props}
        off={off}
        main={label ? { label, onPress: (event) => setAnchor(event.currentTarget) } : undefined}
        onMenu={label || remove ? (at, anchor) => setMenu({ at, anchor }) : undefined}
      />
      {menu && (label || remove) ? (
        <MailRowMenu
          portal
          target={menu}
          label={props.name}
          onClose={() => setMenu(null)}
          items={[
            ...(label ? [{ label, icon: "clip" as const, onPress: () => setAnchor(menu.anchor) }] : []),
            ...(off && remove ? [{ label: off.label, icon: "x" as const, onPress: remove }] : []),
          ]}
        />
      ) : null}
      {preview && anchor ? (
        <LetterPreview
          messageId={preview.messageId}
          items={[preview.item]}
          activeId={preview.item.id}
          files={preview.files}
          usePdf={usePdf}
          close={() => setAnchor(null)}
          returnFocus={() => anchor}
        />
      ) : null}
    </>
  );
}

/** The refusal line, as the kit draws a file's note. */
export function ForwardRefusal({ sentence }: { sentence: string }) {
  return (
    <SendStatus place="start" sign="clip">
      {sentence}
    </SendStatus>
  );
}
