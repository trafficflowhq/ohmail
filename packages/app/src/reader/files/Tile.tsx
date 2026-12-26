/**
 * ONE FILE OF A LETTER AS ITS TILE: what it is, how it stands, and the one or two things a press does. A file on its way
 * says so; one that did not arrive says why and offers what helps.
 */
import { useRef, useState } from "react";
import { formatFileSize as sizeOf } from "@ohmail/ui/file-size";
import { FileNotArrived, FileTile } from "@ohmail/ui/mail";
import { faultOf, fellSilent, fileLookOf, isComing, smallPictureOf } from "@ohmail/app-logic/reader";
import { MailRowMenu, type MenuTarget } from "../../place-list/MailRowMenu.js";
import { useFrame } from "../../frame/commands.js";
import { NONE } from "../../host/index.js";
import { useLocale, useText } from "../../text/index.js";
import type { ReaderFile, ReaderFiles } from "../ports.js";
import { useSmallPicture } from "./small-picture.js";

const KIND: Record<ReturnType<typeof fileLookOf>, string> = {
  image: "IMG",
  pdf: "PDF",
  text: "TXT",
  other: "FILE",
};

/** A file's kind as its tile prints it: the declared type's, or the name's ending as it stands, never cut. */
export function kindOf(item: ReaderFile): string {
  const look = fileLookOf(item.mimeType);
  /* Text says its own declared kind where that is a short word (CSV), plain text TXT. */
  const mime = (item.mimeType.split(";")[0] ?? "").trim().toLowerCase();
  /* A calendar part is ICS by its declared type alone — whatever the name ends in. */
  if (
    mime === "text/calendar" ||
    mime === "application/ics" ||
    (mime === "text/plain" && /\.ics$/i.test(item.filename))
  )
    return "ICS";
  const sub = mime.split("/")[1] ?? "";
  if (look === "text" && sub !== "plain" && /^[a-z]{2,4}$/.test(sub)) return sub.toUpperCase();
  if (look !== "other") return KIND[look];
  const dot = item.filename.lastIndexOf(".");
  return dot > 0 && dot < item.filename.length - 1 ? item.filename.slice(dot + 1).toUpperCase() : KIND.other;
}

export type Preview = (id: string, returnFocus: () => HTMLElement | null) => void | Promise<boolean>;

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
export function NamedFile({ item }: { item: ReaderFile }) {
  const locale = useLocale();
  return <FileTile kind={kindOf(item)} name={item.filename} size={sizeOf(item.sizeBytes, locale)} />;
}

/** A file on its way, or asked for again by itself: it says how it stands and offers nothing to press. */
function ComingFile({ item }: { item: ReaderFile }) {
  const t = useText("attachments");
  const quiet = !item.reasking || fellSilent(item);
  const line = !item.reasking
    ? t("loading")
    : quiet
      ? t("stillLoading")
      : t("faultWillRetry", { reason: t(faultOf(item).key) });
  return (
    <FileNotArrived
      state={quiet ? "fetching" : "failed"}
      kind={kindOf(item)}
      name={item.filename}
      line={line}
    />
  );
}

export function Tile({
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
  const small = useSmallPicture(smallPictureOf(item));
  if (isComing(item)) return <ComingFile item={item} />;
  if (item.state === "too_large")
    return <FileNotArrived state="large" kind={kind} name={item.filename} line={t("tooLarge", { size })} />;
  if (item.state === "failed") {
    const fault = faultOf(item);
    const reason = t(fault.key);
    const silent = fellSilent(item);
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
          line={silent ? t("notLoaded") : reason}
          cause={silent ? reason : undefined}
          way={way}
          onMenu={way ? openMenu : undefined}
        />
        {way && menu ? (
          <MailRowMenu target={menu} label={item.filename} onClose={() => setMenu(null)} items={[way]} />
        ) : null}
      </>
    );
  }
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
        busy: busy || item.saving,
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
        look={small.look}
        main={inspect ?? download}
        save={download}
        onMenu={openMenu}
      />
      {small.source}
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
