/**
 * A LETTER'S FILES, drawn from the list the shell's file door holds; nothing here fetches. A press on a file that can
 * be looked at opens the shell's one look, any other press saves. A file that did not arrive says one whole sentence
 * and offers what helps, on its tile, or nothing where nothing helps.
 */
import { useEffect, useState } from "react";
import { formatFileSize as sizeOf } from "@ohmail/ui/file-size";
import { FileNotArrived, Files as KitFiles } from "@ohmail/ui/mail";
import { fileLookOf, isAuthListFailure, listRetryIsOffered } from "@ohmail/app-logic/reader";
import { useBrowserOnline } from "@ohmail/app-logic/session/browser-online";
import { NONE } from "../../host/index.js";
import { useLocale, useText } from "../../text/index.js";
import { FilePreview, isLinkList, type PdfLook } from "../look/FilePreview.js";
import type { HostLook, ReaderFile, ReaderFileList, ReaderFiles, ReaderParts } from "../ports.js";
import { kindOf, NamedFile, Tile } from "./Tile.js";

function listFailureKey(code: string | null): string {
  if (isAuthListFailure(code)) return "listSignedOut";
  if (code === "timeout") return "listTimeout";
  if (code === "network") return "listOffline";
  return "listFailed";
}

function ListNotice({ list }: { list: Extract<ReaderFileList, { state: "failed" | "loading" }> }) {
  const t = useText("attachments");
  const online = useBrowserOnline();
  /* Offline, a failed check is the line itself: say what could not be checked. No retry can work until it is back. */
  const offline = !online && list.code === "network";
  if (list.state === "loading") {
    if (!list.retrying) return null;
    /* Asked again by itself: without a line the notice says what to look at, and there is nothing to press. */
    if (offline) return <FileNotArrived state="list" line={t("offlineAttachments")} />;
    return list.code === "network" ? (
      <FileNotArrived state="list" line={t("listOffline")} />
    ) : (
      <FileNotArrived state="list" line={t("listRetrying")} way={{ label: t("listRetry"), busy: true }} />
    );
  }
  const way =
    online && listRetryIsOffered(list.code, list.retryable)
      ? { label: t("listRetry"), onPress: list.onRetry }
      : undefined;
  return (
    <FileNotArrived
      state="list"
      line={offline ? t("offlineAttachments") : t(listFailureKey(list.code))}
      way={way}
    />
  );
}

/** A press on a file in a host with a viewer of its own: the file comes through the door first, then the viewer opens. */
function hostPreview(files: ReaderParts["files"], viewer: HostLook, messageId: string) {
  return (id: string) =>
    files !== NONE && files.show
      ? files.show(messageId, id, async () => (await viewer(messageId, id)) !== false)
      : viewer(messageId, id);
}

export function LetterFiles({
  messageId,
  selection,
  parts,
  omit,
}: {
  messageId: string;
  selection?: string;
  omit?: string | undefined;
  parts: Pick<ReaderParts, "files" | "look">;
}) {
  const t = useText("attachments");
  const locale = useLocale();
  const { files, look: viewer } = parts;
  const [picked, setPicked] = useState<{
    id: string;
    messageId: string;
    selection: string | undefined;
    returnFocus: () => HTMLElement | null;
  } | null>(null);
  const active = picked?.messageId === messageId && picked.selection === selection ? picked : null;
  useEffect(() => setPicked(null), [messageId, selection]);
  const select = (id: string, returnFocus: () => HTMLElement | null) =>
    setPicked({ id, returnFocus, messageId, selection });
  const preview =
    viewer === NONE ? null : typeof viewer === "function" ? hostPreview(files, viewer, messageId) : select;
  /* A host's own viewer may open fewer types than the reader looks at: a file of another type is saved. */
  const shows = typeof viewer === "function" ? viewer.shows : undefined;
  /* Keyed on the hold alone: the door changes identity while it fetches (Download all), a hold must not. */
  const hold = files === NONE ? undefined : files.hold;
  useEffect(() => hold?.(messageId), [hold, messageId]);
  if (files === NONE) return null;
  const list = files.itemsOf(messageId, { includeInlineParts: true });
  if (list.state === "failed" || list.state === "loading") return <ListNotice list={list} />;
  if (list.state !== "ready") return null;
  /* The door already leaves out an invitation's calendar body that a listed calendar file carries (Google's pair); one
     it lists is the event's one copy (Exchange, Outlook), a file the person can save. */
  const items = omit ? list.items.filter((item) => item.id !== omit) : list.items;
  if (items.length === 0) return null;
  // The system viewer cannot route an individual URI through the phone's link confirmation.
  const hostViewer = typeof viewer === "function";
  const look = hostViewer ? { usePdf: null } : viewer;
  const many = items.length > 1;
  const complete = !items.some((item) => item.metadataOnly);
  return (
    <KitFiles
      summary={
        many
          ? t("count", {
              count: items.length,
              size: sizeOf(
                items.reduce((sum, item) => sum + item.sizeBytes, 0),
                locale,
              ),
            })
          : undefined
      }
      all={
        many && complete
          ? {
              label: t("downloadAll"),
              busy: files.downloadingAll(messageId),
              onPress: () =>
                files.downloadAll(messageId, { includeInlineParts: true, ...(omit ? { omit } : {}) }),
            }
          : undefined
      }
    >
      {items.map((item) =>
        item.metadataOnly ? (
          <NamedFile key={JSON.stringify([messageId, item.id])} item={item} />
        ) : (
          <Tile
            key={JSON.stringify([messageId, item.id])}
            messageId={messageId}
            item={item}
            files={files}
            preview={hostViewer && isLinkList(item) ? select : preview}
            shows={isLinkList(item) ? undefined : shows}
          />
        ),
      )}
      {active && typeof look === "object" && items.some((item) => item.id === active.id) ? (
        <LetterPreview
          messageId={messageId}
          items={items}
          activeId={active.id}
          select={hostViewer ? undefined : (id) => select(id, active.returnFocus)}
          returnFocus={active.returnFocus}
          close={() => setPicked(null)}
          files={files}
          usePdf={look.usePdf}
          omit={omit}
        />
      ) : null}
    </KitFiles>
  );
}

export function LetterPreview({
  messageId,
  items: listed,
  activeId,
  select,
  close,
  returnFocus,
  files,
  usePdf,
  omit,
}: {
  messageId: string;
  items: readonly ReaderFile[];
  activeId: string;
  select?: ((id: string) => void) | undefined;
  close: () => void;
  returnFocus: () => HTMLElement | null;
  files: ReaderFiles;
  usePdf: PdfLook | null;
  omit?: string | undefined;
}) {
  const t = useText("attachmentPreview");
  const attachments = useText("attachments");
  const locale = useLocale();
  // The file in view stays, so its place never points at nothing.
  const items = listed.filter((item) => !item.metadataOnly || item.id === activeId);
  const index = items.findIndex((item) => item.id === activeId);
  const item = items[index]!;
  const { releasePreviews, ensure } = files;
  useEffect(() => () => releasePreviews?.(messageId), [messageId, releasePreviews]);
  /* Said for a file already here too: the one looked at is not let go for room. */
  const idle = item.state === "idle";
  useEffect(() => {
    if (fileLookOf(item.mimeType) !== "other") ensure(messageId, activeId, { view: true });
  }, [activeId, ensure, idle, item.mimeType, messageId]);
  const facts = [
    kindOf(item),
    sizeOf(item.sizeBytes, locale),
    ...(items.length > 1 ? [t("count", { index: index + 1, total: items.length })] : []),
  ];
  return (
    <FilePreview
      item={item}
      facts={facts.join(" · ")}
      blob={files.blobOf?.(messageId, activeId)}
      usePdf={usePdf}
      onClose={close}
      returnFocus={returnFocus}
      step={
        select && items.length > 1
          ? (delta) => select(items[(index + delta + items.length) % items.length]!.id)
          : undefined
      }
      retry={() => ensure(messageId, activeId, { retry: true, view: true })}
      download={{ label: t("download"), busy: item.saving, onPress: () => files.open(messageId, activeId) }}
      all={
        items.length > 1 && items.length === listed.length
          ? {
              label: attachments("downloadAll"),
              busy: files.downloadingAll(messageId),
              onPress: () =>
                files.downloadAll(messageId, { includeInlineParts: true, ...(omit ? { omit } : {}) }),
            }
          : undefined
      }
    />
  );
}
