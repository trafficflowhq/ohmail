/**
 * A LETTER'S FILES, drawn from the list the shell's file door holds; nothing here fetches. A press on a file that can
 * be looked at opens the shell's one look, any other press saves. A file that did not arrive says one whole sentence
 * and offers what helps, on its tile, or nothing where nothing helps.
 */
import { useEffect, useRef, useState } from "react";
import { FileNotArrived, FileTile, Files as KitFiles } from "@ohmail/ui/mail";
import {
  faultOf,
  fileLookOf,
  isAuthListFailure,
  listRetryIsOffered,
  thumbnailOf,
} from "@ohmail/app-logic/reader";
import { MailRowMenu, type MenuTarget } from "../../place-list/MailRowMenu.js";
import { useFrame } from "../../frame/commands.js";
import { NONE } from "../../host/index.js";
import { useLocale, useText } from "../../text/index.js";
import { FilePreview, isLinkList, type PdfLook } from "../look/FilePreview.js";
import type { ReaderFile, ReaderFileList, ReaderFiles, ReaderParts } from "../ports.js";

const KIND: Record<ReturnType<typeof fileLookOf>, string> = {
  image: "IMG",
  pdf: "PDF",
  text: "TXT",
  other: "FILE",
};

/** A file's kind as its tile prints it: the declared type's, or the name's ending as it stands, never cut. */
function kindOf(item: ReaderFile): string {
  const look = fileLookOf(item.mimeType);
  /* Text says its own declared kind where that is a short word (CSV), plain text TXT. */
  const mime = (item.mimeType.split(";")[0] ?? "").trim().toLowerCase();
  if (mime === "text/calendar" || (mime === "text/plain" && /\.ics$/i.test(item.filename))) return "ICS";
  const sub = mime.split("/")[1] ?? "";
  if (look === "text" && sub !== "plain" && /^[a-z]{2,4}$/.test(sub)) return sub.toUpperCase();
  if (look !== "other") return KIND[look];
  const dot = item.filename.lastIndexOf(".");
  return dot > 0 && dot < item.filename.length - 1 ? item.filename.slice(dot + 1).toUpperCase() : KIND.other;
}

function sizeOf(bytes: number, locale: string): string {
  const units = ["B", "KB", "MB", "GB"];
  let n = bytes;
  let u = 0;
  while (n >= 1000 && u < units.length - 1) {
    n /= 1000;
    u += 1;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: n < 10 && u > 0 ? 1 : 0 }).format(n)} ${units[u]}`;
}

type Preview = (id: string, returnFocus: () => HTMLElement | null) => void | Promise<boolean>;

function useFilePreview(look: Preview | null, id: string) {
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const start = (anchor: HTMLElement) => {
    if (look === null || busy) return;
    const result = look(id, () => (anchor.isConnected ? anchor : trigger.current));
    if (!(result instanceof Promise)) return;
    setBusy(true);
    void result
      .then(
        (shown) => {
          if (shown === false) setFailed(true);
        },
        () => setFailed(true),
      )
      .finally(() => setBusy(false));
  };
  return { failed, busy, start, trigger };
}

/** A file this device knows by name and size only: nothing of it can be opened or saved here. */
function NamedFile({ item }: { item: ReaderFile }) {
  const locale = useLocale();
  return <FileTile kind={kindOf(item)} name={item.filename} size={sizeOf(item.sizeBytes, locale)} />;
}

function Tile({
  messageId,
  item,
  files,
  preview,
  shows,
}: {
  messageId: string;
  item: ReaderFile;
  files: ReaderFiles;
  preview: Preview | null;
  /** The host viewer's types, where it names them. */
  shows?: ((mimeType: string) => boolean) | undefined;
}) {
  const t = useText("attachments");
  const tb = useText("body");
  const { host } = useFrame();
  const look = fileLookOf(item.mimeType) !== "other" && (shows?.(item.mimeType) ?? true) ? preview : null;
  const { failed, busy, start, trigger } = useFilePreview(look, item.id);
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const openMenu = (at: MenuTarget["at"], anchor: HTMLElement) => setMenu({ at, anchor });
  const kind = kindOf(item);
  const size = sizeOf(item.sizeBytes, useLocale());
  if (item.state === "loading")
    return <FileNotArrived state="fetching" kind={kind} name={item.filename} line={t("loading")} />;
  if (item.state === "too_large")
    return <FileNotArrived state="large" kind={kind} name={item.filename} line={t("tooLarge", { size })} />;
  if (item.state === "failed") {
    const fault = faultOf(item);
    const reason = t(fault.key);
    if (item.reasking) {
      return (
        <FileNotArrived
          state="failed"
          kind={kind}
          name={item.filename}
          line={t("faultWillRetry", { reason })}
        />
      );
    }
    const recover = host.session.recover;
    const way =
      fault.way === "retry"
        ? { label: t("listRetry"), onPress: () => files.ensure(messageId, item.id, { retry: true }) }
        : fault.way === "signIn" && recover !== NONE
          ? { label: tb("signIn"), onPress: () => recover("signIn") }
          : undefined;
    return (
      <>
        <FileNotArrived
          state="failed"
          kind={kind}
          name={item.filename}
          line={reason}
          way={way}
          onMenu={way ? openMenu : undefined}
        />
        {way && menu ? (
          <MailRowMenu target={menu} label={item.filename} onClose={() => setMenu(null)} items={[way]} />
        ) : null}
      </>
    );
  }
  const thumb = thumbnailOf(item);
  const download = {
    label: t("download", { name: item.filename }),
    busy: item.saving,
    onPress: () => files.open(messageId, item.id),
  };
  if (failed) {
    return (
      <FileNotArrived
        state="failed"
        kind={kind}
        name={item.filename}
        line={t("previewFailed")}
        way={{
          label: t("previewSave"),
          full: t("previewSaveFile", { name: item.filename }),
          busy: download.busy,
          onPress: download.onPress,
        }}
      />
    );
  }
  const inspect = look
    ? {
        label: t("preview", { name: item.filename }),
        busy,
        ref: trigger,
        onPress: (event: React.MouseEvent<HTMLButtonElement>) => start(event.currentTarget),
      }
    : null;
  return (
    <>
      <FileTile
        kind={kind}
        name={item.filename}
        size={item.inline ? `${size} · ${t("embedded")}` : size}
        look={thumb ? <img src={thumb} alt="" /> : undefined}
        main={inspect ?? download}
        save={download}
        onMenu={openMenu}
      />
      {menu ? (
        <MailRowMenu
          target={menu}
          label={item.filename}
          onClose={() => setMenu(null)}
          items={[
            ...(inspect
              ? [{ label: inspect.label, icon: "clip" as const, onPress: () => start(menu.anchor) }]
              : []),
            { label: download.label, icon: "download", disabled: item.saving, onPress: download.onPress },
          ]}
        />
      ) : null}
    </>
  );
}

function listFailureKey(code: string | null): string {
  if (isAuthListFailure(code)) return "listSignedOut";
  if (code === "timeout") return "listTimeout";
  if (code === "network") return "listOffline";
  return "listFailed";
}

function ListNotice({ list }: { list: Extract<ReaderFileList, { state: "failed" | "loading" }> }) {
  const t = useText("attachments");
  if (list.state === "loading") {
    return list.retrying ? (
      <FileNotArrived state="list" line={t("listRetrying")} way={{ label: t("listRetry"), busy: true }} />
    ) : null;
  }
  const way = listRetryIsOffered(list.code, list.retryable)
    ? { label: t("listRetry"), onPress: list.onRetry }
    : undefined;
  return <FileNotArrived state="list" line={t(listFailureKey(list.code))} way={way} />;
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
    viewer === NONE ? null : typeof viewer === "function" ? (id: string) => viewer(messageId, id) : select;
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
  useEffect(() => {
    if (item.state === "idle" && fileLookOf(item.mimeType) !== "other") ensure(messageId, activeId);
  }, [activeId, ensure, item.mimeType, item.state, messageId]);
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
      retry={() => ensure(messageId, activeId, { retry: true })}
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
