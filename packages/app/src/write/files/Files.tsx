/**
 * THE LETTER'S OWN FILES, in the composer's places: the clip at the foot (its name says the ceiling), a tile each
 * with its way off, the room under them from the first file on (the pictures' quality and how much is used), and
 * one line over the foot for what the last pick could not do. A drop on the letter is a pick.
 */
import type { ComposeAttachment } from "@ohmail/wire";
import { useContext, useEffect, useMemo, useState, type ReactNode, type Ref } from "react";
import { MailRowMenu, type MenuTarget } from "../../place-list/MailRowMenu.js";
import { Attach, AttachRoom, Files, FileTile, SendStatus, type ComposerProps } from "@ohmail/ui/mail";
import { Button } from "@ohmail/ui/base";
import {
  folderDropped,
  serverFileOf,
  sizeOfFile,
  useLetterFiles,
  type LetterCap,
  type LetterFiles,
} from "@ohmail/app-logic/write/files";
import { forwardSourceOf } from "@ohmail/app-logic/writing";
import { fileLookOf } from "@ohmail/app-logic/reader";
import { FilePreview, PdfLookContext } from "../../reader/look/FilePreview.js";
import { useText } from "../../text/index.js";
import type { Writing } from "../ports.js";
import { useWriteBeside } from "../above.js";
import { kindOf } from "./kind.js";
import { useAttachmentIdentity, usePickedFile, useRemovalFocus } from "./file-focus.js";
import { useFileBlob, useWithWaiting } from "./on-server.js";
import { Quality } from "./Quality.js";

export interface FilesView {
  readonly previewOpen: boolean;
  readonly model: LetterFiles;
  /** The foot's clip. */
  readonly attach: ReactNode;
  /** The tiles and the room, or undefined: no file yet. */
  readonly files: ReactNode;
  /** What the last pick or quality move said, and the files still being read; or null. */
  readonly note: string | null;
  /** A file pasted onto or dropped on the letter. */
  readonly onFiles: ((files: File[], folders?: string[]) => void) | undefined;
  readonly heldDrop: ComposerProps["heldDrop"];
}

interface UseFilesOptions {
  list: readonly ComposeAttachment[];
  /** The files as last set, ahead of the screen. */
  now: () => readonly ComposeAttachment[];
  onList: (next: ComposeAttachment[]) => void;
  /** The shell's answer to an accepted pick, before its bytes are read — see `LetterFilesInput`. */
  onStart?: () => void;
  cap: LetterCap;
  locked: boolean;
  /** A forward: the ceiling names the person's own files. */
  forward: boolean;
  messageSelection?: Writing["composeForwardSelection"];
  letterEpochNow?: () => number;
  focusEditor?: () => void;
  /** The letter's files on the account's server: what another device is still handing over, and the bytes of one for a look. */
  onServer?: Writing["composeFiles"];
}

export function useFiles({
  list,
  now,
  onList,
  onStart,
  cap,
  locked,
  forward,
  messageSelection,
  letterEpochNow,
  focusEditor,
  onServer,
}: UseFilesOptions): FilesView {
  const t = useText("write");
  const beside = useWriteBeside();
  const { pickFile } = beside;
  const usePdf = useContext(PdfLookContext);
  const previewWords = useText("attachmentPreview");
  const { active, setPicked, restore, close } = usePickedFile(list);
  const letter = { list, now, onList, onStart, letterEpochNow };
  const model = useWithWaiting(
    useLetterFiles({ ...letter, cap: cap.bytes, pictures: beside.pictures }),
    onServer?.waiting,
  );
  const said = fileNotes(model, (bytes) => beside.size(bytes), t);
  const hasPending = Boolean(messageSelection?.pending.length);
  const pickingLocked = locked || hasPending;
  const identity = useAttachmentIdentity();
  const removalFocus = useRemovalFocus(list, focusEditor);
  const pick = (files: readonly File[], folders: readonly string[] = []): void => {
    if (!pickingLocked && active === null) void model.add([...files, ...folders.map(folderDropped)]);
  };
  return {
    model,
    previewOpen: active !== null,
    attach: (
      <Attach
        buttonRef={removalFocus.attachButton}
        key={letterEpochNow?.()}
        label={t(forward ? "files.attachForward" : "files.attach", { size: beside.size(cap.bytes) })}
        disabled={pickingLocked}
        onFiles={pick}
      />
    ),
    files:
      list.length === 0 && !hasPending ? undefined : (
        <>
          <Files>
            {messageSelection ? <PendingOriginals selection={messageSelection} locked={locked} /> : null}
            {list.map((file, at) => (
              <DraftTile
                key={identity(file)}
                file={file}
                size={beside.size(sizeOfFile(file))}
                buttonRef={(button) => removalFocus.track(at, button)}
                off={
                  locked
                    ? undefined
                    : {
                        label: t("files.remove", { filename: file.filename }),
                        onPress: (from) => {
                          const stays = from === "tile" && removalFocus.writing();
                          const direct = !stays && from === "tile" && focusEditor;
                          if (!stays && !direct) removalFocus.remember(at);
                          model.remove(at);
                          if (direct) direct();
                        },
                      }
                }
                open={(anchor) => {
                  const previous = anchor.ownerDocument.activeElement;
                  const back = () => {
                    if (previous instanceof HTMLElement && previous.isConnected)
                      previous.focus({ preventScroll: true });
                  };
                  restore.current = previous instanceof HTMLInputElement && focusEditor ? focusEditor : back;
                  setPicked(file);
                }}
              />
            ))}
          </Files>
          {active ? (
            <DraftPreview
              read={onServer?.read}
              file={active}
              facts={[
                kindOf(active.filename, active.contentType),
                beside.size(sizeOfFile(active)),
                ...(list.length > 1
                  ? [previewWords("count", { index: list.indexOf(active) + 1, total: list.length })]
                  : []),
              ].join(" · ")}
              usePdf={usePdf}
              close={close}
              step={
                list.length > 1
                  ? (delta) => setPicked(list[(list.indexOf(active) + delta + list.length) % list.length]!)
                  : undefined
              }
            />
          ) : null}
          {messageSelection?.retry && !locked ? (
            <Button kind="quiet" size="s" onPress={messageSelection.retry}>
              {t("forwardSelection.retry")}
            </Button>
          ) : null}
          {list.length > 0 ? (
            <AttachmentUsage list={list} model={model} total={beside.size(cap.bytes)} locked={locked} />
          ) : null}
        </>
      ),
    note: said.length > 0 ? said.join(" ") : null,
    onFiles: pickingLocked ? undefined : pick,
    heldDrop: pickingLocked || active !== null ? undefined : heldDropOf(pickFile, model),
  };
}

function heldDropOf(
  pickFile: ReturnType<typeof useWriteBeside>["pickFile"],
  model: LetterFiles,
): FilesView["heldDrop"] {
  if (pickFile === undefined || pickFile === "none") return undefined;
  const { looksLikeDrag, matchesDrop, take } = pickFile;
  return { looksLikeDrag, matchesDrop, receive: () => void model.add(() => take()) };
}

function PendingOriginals({
  selection,
  locked,
}: {
  selection: NonNullable<Writing["composeForwardSelection"]>;
  locked: boolean;
}) {
  const t = useText("write");
  return selection.pending.map((source) => (
    <FileTile
      key={source.id}
      kind="EML"
      name={source.subject}
      size={source.sender}
      wrapName
      off={
        locked
          ? undefined
          : {
              label: t("files.remove", { filename: source.filename }),
              onPress: () => selection.remove(source.id),
            }
      }
    />
  ));
}

function AttachmentUsage({
  list,
  model,
  total,
  locked,
}: {
  list: readonly ComposeAttachment[];
  model: LetterFiles;
  total: string;
  locked: boolean;
}) {
  const t = useText("write");
  const { size } = useWriteBeside();
  const saved = model.notes.saved;
  const hasPicture = list.some((file) => fileLookOf(file.contentType) === "image");
  return (
    <AttachRoom
      used={t("files.used", { used: size(model.used), total })}
      weight={saved === null ? undefined : t("files.saved", { from: size(saved.from), to: size(saved.to) })}
    >
      {model.level === "none" || !hasPicture ? null : (
        <Quality level={model.level} locked={locked} onLevel={model.setLevel} />
      )}
    </AttachRoom>
  );
}

function useFileImage(blob: Blob | undefined, image: boolean): string | undefined {
  const [url, setUrl] = useState<{ blob: Blob; value: string } | null>(null);
  useEffect(() => {
    if (!image || !blob || typeof URL.createObjectURL !== "function") return;
    const value = URL.createObjectURL(blob);
    setUrl({ blob, value });
    return () => URL.revokeObjectURL?.(value);
  }, [blob, image]);
  return url && url.blob === blob ? url.value : undefined;
}

function DraftTile({
  file,
  size,
  off,
  open,
  buttonRef,
}: {
  file: ComposeAttachment;
  size: string;
  off?: { label: string; onPress: (from: "tile" | "menu") => void };
  open: (anchor: HTMLElement) => void;
  buttonRef: Ref<HTMLButtonElement>;
}) {
  const t = useText("attachments");
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const preview = t("preview", { name: file.filename });
  const source = forwardSourceOf(file);
  const image = fileLookOf(file.contentType) === "image";
  // The small picture of one that is on the server alone is not worth its bytes: the look at it fetches them.
  const blob = useFileBlob(file, image && serverFileOf(file)?.here !== false, undefined);
  const src = useFileImage(blob ?? undefined, image);
  return (
    <>
      <FileTile
        kind={kindOf(file.filename, file.contentType)}
        name={source?.subject ?? file.filename}
        size={source ? `${source.sender} · ${size}` : size}
        wrapName={source !== undefined}
        look={src ? <img src={src} alt="" /> : undefined}
        main={{
          label: preview,
          ref: buttonRef,
          onPress: (event) => open(event.currentTarget),
          onMouseDown: (event) => {
            const current = event.currentTarget.ownerDocument.activeElement;
            if (
              current instanceof HTMLElement &&
              (current.isContentEditable || current.matches("input, textarea"))
            )
              event.preventDefault();
          },
        }}
        off={off && { label: off.label, onPress: () => off.onPress("tile") }}
        onMenu={(at, anchor) => setMenu({ at, anchor })}
      />
      {menu ? (
        <MailRowMenu
          portal
          target={menu}
          label={file.filename}
          onClose={() => setMenu(null)}
          items={[
            {
              label: preview,
              icon: "clip",
              onPress: () => {
                menu.anchor.focus({ preventScroll: true });
                open(menu.anchor);
              },
            },
            ...(off ? [{ label: off.label, onPress: () => off.onPress("menu"), icon: "x" as const }] : []),
          ]}
        />
      ) : null}
    </>
  );
}

function DraftPreview({
  file,
  facts,
  usePdf,
  close,
  step,
  read,
}: {
  read: NonNullable<Writing["composeFiles"]>["read"] | undefined;
  file: ComposeAttachment;
  facts: string;
  usePdf: React.ContextType<typeof PdfLookContext>;
  close: () => void;
  step?: (delta: number) => void;
}) {
  const kind = fileLookOf(file.contentType);
  const blob = useFileBlob(file, kind !== "other", read);
  const src = useFileImage(blob ?? undefined, kind === "image");
  const coming = kind !== "other" && blob === undefined && serverFileOf(file)?.here === false;
  return (
    <FilePreview
      item={{
        id: file.filename,
        filename: file.filename,
        mimeType: file.contentType,
        sizeBytes: sizeOfFile(file),
        state: coming ? "loading" : blob === null ? "failed" : "ready",
        inline: false,
        objectUrl: src,
      }}
      facts={facts}
      blob={blob ?? undefined}
      usePdf={usePdf}
      onClose={close}
      step={step}
    />
  );
}

/** A file's line over the foot, as the kit draws it. */
export function FilesNote({ sentence }: { sentence: string }) {
  return (
    <SendStatus place="start" sign="clip">
      {sentence}
    </SendStatus>
  );
}

export function MissingFilesNote({ names, remove }: { names: readonly string[]; remove: () => void }) {
  const t = useText("compose");
  return (
    <SendStatus place="start" sign="clip" acts={[{ label: t("removeMissingFiles"), onPress: remove }]}>
      {t("reattachAfterRecovery", { filenames: names.join(", ") })}
    </SendStatus>
  );
}

function fileNotes(
  model: ReturnType<typeof useLetterFiles>,
  size: ReturnType<typeof useWriteBeside>["size"],
  t: ReturnType<typeof useText>,
): string[] {
  const { notes } = model;
  const said: string[] = [];
  if (model.attaching.length > 0)
    said.push(t("files.still", { name: model.attaching[0]!, count: model.attaching.length }));
  if (notes.refusedAt !== null)
    said.push(t("files.refused", { size: size(notes.refusedAt), filenames: notes.refusedNames.join(", ") }));
  if (notes.unreadable.length > 0)
    said.push(t("files.unreadableNamed", { filenames: notes.unreadable.join(", ") }));
  if (notes.dropUnreadable) said.push(t("files.unreadable"));
  if (notes.folders.length > 0) said.push(t("files.folder", { names: notes.folders.join(", ") }));
  if (notes.twice.length > 0) said.push(t("files.twice", { filenames: notes.twice.join(", ") }));
  if (notes.qualityKept !== null) said.push(t("files.qualityKept", { size: size(notes.qualityKept) }));
  return said;
}
