/**
 * THE RAIL'S FOLDERS GROUP, drawn by the folder place for the frame's life while the account uses folders: the shelf
 * and All folders (`FolderRail`), fed off the ground alone (`useFolderRailLive`), never a folder's own model. A
 * folder opens its place, and is then the shelf's newest used one.
 *
 * THE PINS AND THE FOLDERS USED LAST are kept here for the frame's life only: the device's record of them (two
 * stored keys per account, with sign-out's and the erasure's sweeps) is not built yet.
 *
 * A LETTER DRAGGED FROM A LIST onto a folder is filed there by the list (the frame's gesture finds the folder's box);
 * here each folder only says whether it would take it.
 */
import { useState } from "react";
import type { FolderAct, FolderEntity } from "@ohmail/wire";
import { RECENT_SIZE, shelfKeyOf, useFolderRailLive, usedNow } from "@ohmail/app-logic/folder";
import { useConsent } from "@ohmail/app-logic/consent";
import { isRemovedMailbox } from "@ohmail/app-logic/mail-state/mail-state";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import { syncMayRead } from "@ohmail/app-logic/session/sync-scheduler";
import { mailboxAddressCount } from "@ohmail/app-logic/reader";
import { useMailState } from "@ohmail/app-logic/mail-state";
import { dropLegal } from "@ohmail/app-logic/lists/drag-source";
import { useSaidOnArrival } from "@ohmail/ui/base";
import { useDragFeed, useFrame } from "../frame/commands.js";
import { useSignal } from "../frame/feeds.js";
import { usePressWhereOn } from "../frame/room.js";
import { NONE } from "../host/index.js";
import { useText } from "../text/index.js";
import { useResultText } from "../text/use-result-text.js";
import { FolderRail } from "./FolderRail.js";

const FOLDER_DELETE_SETTLE_MS = 250;
const FOLDER_DELETE_SETTLE_WINDOW_MS = 1_500;

/** The shelf's loading note: its words are said on arrival, held from a reader for a frame, then given. */
function FolderLoading({ text }: { text: string }) {
  const held = useSaidOnArrival(true);
  return (
    <p className="oh-text oh-railnote" role="status">
      <span aria-hidden={held || undefined}>{text}</span>
    </p>
  );
}

/** Give a just-recorded folder delete a bounded completion drain before the ordinary wake/poll path. */
export async function settleFolderDelete(
  engine: { syncOnce?: () => Promise<void>; verbRead(): { get<T>(kind: string, id: string): T | undefined } },
  id: string,
): Promise<void> {
  if (engine.syncOnce === undefined) return;
  const until = Date.now() + FOLDER_DELETE_SETTLE_WINDOW_MS;
  for (;;) {
    const folder = engine.verbRead().get<{ op?: { error?: string } }>("folder", id);
    if (folder === undefined || folder.op?.error !== undefined || Date.now() >= until) return;
    await new Promise((resolve) => setTimeout(resolve, FOLDER_DELETE_SETTLE_MS));
    await engine.syncOnce().catch(() => undefined);
  }
}

export function FolderRailSeat() {
  const live = useFolderRailLive();
  const { mailboxes } = useMailState();
  const { host, route, commands, report, plan } = useFrame();
  const consent = useConsent();
  const press = usePressWhereOn();
  const rail = useText("rail");
  const words = useResultText(rail);
  /* A letter dragged from a list: each folder that would take it says so, the one under the pointer most. */
  const dragging = useSignal(useDragFeed());
  const [localPins, setPinned] = useState<readonly string[]>([]);
  const [recent, setRecent] = useState<readonly string[]>([]);
  const summary = host.wires.folderSummary;
  const writable = live?.ready === true && consent.foldersStorable && press !== null && summary !== NONE;
  const available = (mailboxes ?? []).filter(
    (mailbox) =>
      !isRemovedMailbox(mailbox) &&
      mailbox.status !== "disabled" &&
      consent.folderMailboxesOff[mailbox.id] === undefined,
  );
  const run = useStableCallback(async (act: FolderAct, target?: FolderEntity) => {
    if (!writable || press === null || !syncMayRead(host.engine)) return;
    if (act.kind === "folder_create" && !available.some((mailbox) => mailbox.id === act.mailboxId)) return;
    if (target !== undefined) {
      const liveFolder = host.engine.verbRead().get<FolderEntity>("folder", target.id);
      if (
        !liveFolder ||
        liveFolder.mailboxId !== target.mailboxId ||
        liveFolder.name !== target.name ||
        !available.some((mailbox) => mailbox.id === target.mailboxId)
      )
        return;
      if (act.kind === "folder_op_dismiss" ? liveFolder.op?.error === undefined : liveFolder.op !== undefined)
        return;
    }
    const verdict = await press.dispatchPress(act);
    if (act.kind === "folder_delete" && verdict.kind === "applied") {
      await settleFolderDelete(host.engine, act.folderId);
    }
    if (verdict.kind === "refused") report(words.current("folderVerbFailed"));
  });
  if (live === null) return null;
  if (live.ready && live.folders.length === 0 && !(writable && available.length > 0)) return null;
  const preferences = consent.preferences;
  const ids = preferences?.values.folderPins;
  const byId = new Map(live.folders.map((folder) => [folder.id, shelfKeyOf(folder)]));
  const pinned = Array.isArray(ids) ? ids.flatMap((id) => byId.get(id) ?? []) : localPins;
  const pin = (key: string, action: "pin" | "unpin") => {
    const folder = live.folders.find((f) => shelfKeyOf(f) === key);
    changeFolderPin(preferences, folder, key, action, setPinned);
  };
  const visitId = route.place === "folder" ? route.sub : null;
  const opened = visitId === null ? undefined : live.folders.find((f) => f.id === visitId);
  const go = (folder: FolderEntity): void => {
    setRecent((was) => usedNow(was, shelfKeyOf(folder), pinned));
    commands.go({ place: "folder", sub: folder.id }, { whole: true });
  };
  return (
    <FolderRail
      narrow={plan.rail === "dock"}
      tapMenus={plan.rail === "dock" || plan.pointer === "coarse"}
      scope={host.session.scope}
      folders={live.folders}
      mailboxCount={mailboxes === null ? undefined : mailboxAddressCount(mailboxes)}
      writable={
        writable
          ? {
              run,
              summary,
              mailboxes: available.map(({ id, address }) => ({ id, label: address })),
            }
          : undefined
      }
      messages={live.messages}
      shelf={{
        pinned,
        recent,
        /* Pinning takes the folder out of the ones used last; taking a pin off puts it first of them. */
        pin: (key) => {
          pin(key, "pin");
          setRecent((was) => was.filter((k) => k !== key));
        },
        unpin: (key) => {
          pin(key, "unpin");
          setRecent((was) => [key, ...was.filter((k) => k !== key)].slice(0, RECENT_SIZE));
        },
      }}
      open={opened === undefined ? null : shelfKeyOf(opened)}
      visitId={visitId}
      go={go}
      drag={
        dragging === null
          ? null
          : {
              over:
                dragging.over?.kind === "folder" ? `${dragging.over.mailboxId}|${dragging.over.name}` : null,
              /* A folder a rename or delete stands on takes nothing until it settles; one being made takes it, and
                 the move waits for it. */
              takes: (f) =>
                (f.op === undefined || (f.op.kind === "create" && f.op.error === undefined)) &&
                dropLegal(
                  { kind: "folder", folderId: f.id, mailboxId: f.mailboxId, name: f.name },
                  dragging.messages,
                ),
            }
      }
    >
      {!live.ready && live.folders.length === 0 ? <FolderLoading text={rail("folderLoading")} /> : null}
    </FolderRail>
  );
}

export function changeFolderPin(
  preferences: ReturnType<typeof useConsent>["preferences"],
  folder: Pick<FolderEntity, "id"> | undefined,
  key: string,
  action: "pin" | "unpin",
  setPinned: (update: (was: readonly string[]) => readonly string[]) => void,
) {
  if (preferences && folder) {
    preferences.change({ member: "folderPins", action, mode: "edit", value: folder.id });
  } else if (action === "pin") setPinned((was) => (was.includes(key) ? was : [...was, key]));
  else setPinned((was) => was.filter((k) => k !== key));
}
