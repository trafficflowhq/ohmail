import type { ComposeAttachment } from "@ohmail/wire";
import { scopeSuffix, type StorageScope } from "../storage/scope.js";
import { isOnServer, serverFileOf, type ServerFile } from "../write/server-file.js";

/** An attachment between two windows. What it is on the server is known by the object, which a message copies: it travels beside. */
type MovedFile = ComposeAttachment & { onServer?: Omit<ServerFile, "slot"> };

function toMove(file: ComposeAttachment, whole: (id: string) => string | null): MovedFile {
  const it = serverFileOf(file);
  if (it === undefined) return file;
  // What the window it came from knew stands too: this one may be offline and not have asked the server yet.
  const sum = whole(it.id) ?? it.contentSha256 ?? null;
  // One still on its way is taken over by its bytes: the window it leaves takes its upload back.
  if (it.here && sum === null) return file;
  return {
    ...file,
    onServer: {
      id: it.id,
      sizeBytes: it.sizeBytes,
      here: it.here,
      ...(sum !== null ? { contentSha256: sum } : {}),
    },
  };
}

function moved({ onServer, ...file }: MovedFile): ComposeAttachment {
  if (onServer !== undefined) isOnServer(file, { slot: "", ...onServer });
  return file;
}

const RECEIVE_MS = 30_000;

export function composeWindowFilesChannel(owner: StorageScope, id: string): string {
  return `ohmail.compose.files.${scopeSuffix(owner)}.${id}`;
}

function openChannel(owner: StorageScope, id: string): BroadcastChannel | null {
  try {
    return new BroadcastChannel(composeWindowFilesChannel(owner, id));
  } catch {
    return null;
  }
}

/** A picked file stays in memory. The source keeps its editor until the destination accepts it. */
export function offerComposeWindowFiles(
  owner: StorageScope,
  id: string,
  files: ComposeAttachment[],
  /** The checksum of the file the server has whole, or null. */
  whole: (id: string) => string | null = () => null,
) {
  const channel = openChannel(owner, id);
  if (!channel) return null;
  let complete: (received: boolean) => void = () => {};
  const received = new Promise<boolean>((resolve) => {
    complete = resolve;
  });
  const end = (success: boolean) => {
    clearTimeout(timer);
    channel.close();
    complete(success);
  };
  const timer = setTimeout(() => end(false), RECEIVE_MS);
  channel.onmessage = ({ data }) => {
    if (data === "ready") {
      try {
        channel.postMessage(files.map((file) => toMove(file, whole)));
      } catch {
        end(false);
      }
    } else if (data === "received") {
      end(true);
    }
  };
  return { received, cancel: () => end(false) };
}

let incoming: { owner: StorageScope; id: string; files: ComposeAttachment[] } | undefined;

export function receiveComposeWindowFiles(
  owner: StorageScope,
  id: string,
  done: (received: boolean) => void,
): () => void {
  const channel = openChannel(owner, id);
  if (!channel) {
    done(false);
    return () => {};
  }
  const cancel = () => {
    clearTimeout(timer);
    channel.close();
  };
  const timer = setTimeout(() => {
    cancel();
    done(false);
  }, RECEIVE_MS);
  channel.onmessage = ({ data }) => {
    if (!Array.isArray(data) || data.length === 0 || !data.every(isAttachment)) return;
    incoming = { owner, id, files: data.map(moved) };
    channel.postMessage("received");
    cancel();
    done(true);
  };
  channel.postMessage("ready");
  return cancel;
}

function isAttachment(value: unknown): value is ComposeAttachment {
  if (!value || typeof value !== "object") return false;
  const file = value as Partial<ComposeAttachment>;
  return (
    typeof file.filename === "string" &&
    typeof file.contentType === "string" &&
    typeof file.contentBase64 === "string"
  );
}

export function takeComposeWindowFiles(owner: StorageScope, id: string): ComposeAttachment[] {
  if (incoming?.owner !== owner || incoming.id !== id) return [];
  const files = incoming.files;
  incoming = undefined;
  return files;
}
