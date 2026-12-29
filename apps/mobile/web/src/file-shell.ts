/**
 * THE PHONE PAGE'S FILE SHELL. Native fetches a letter's file once and holds it (`file.prepare`); this page gets the
 * hold's name, the file's size and a photo's small picture, never the file. A press on Save names the part and its
 * sender's name for it (`file.save`) and native hands the held file to the system's own picker. A person who puts the
 * picker away is not told anything; a save that failed says so. Looking at a file is native's too (`phoneLook`): the
 * system's own viewer, for the types it is asked to open; this page frames no PDF. The bytes come here only for what is
 * drawn here: the pictures in a letter's text, an invitation's words, and the look at a file that goes with a forward.
 */
import { MutationRejectedError, retryAfterIn, type StagedPreview } from "@ohmail/client-engine";
import type { FileShell } from "@ohmail/app-logic/reader/attachments";
import type { HostLook } from "@ohmail/app/reader";
import { cleanMime } from "../../src/shell/file-save";
import { SHOWN_TYPES } from "../../src/shell/file-show";
import { BridgeRefused, type Bridge } from "./bridge";
import { bytesOfBase64 } from "./engine-package";

/** One file over the person's mail link: the mail server's own read (three minutes) and a minute to reach it. */
const PREPARE_DEADLINE_MS = 4 * 60_000;
/** Viewing and saving wait for the person, who may read or pick a folder for many minutes; answer only at dismissal. */
const DOCUMENT_DEADLINE_MS = 10 * 60_000;

/** The bridge's own word for a file that did not come, as the engine reads a transport's. */
function transportFault(error: unknown): unknown {
  if (!(error instanceof BridgeRefused)) return error;
  const code = error.refused === "deadline" ? "timeout" : error.refused === "unreachable" ? "network" : error.refused;
  return new MutationRejectedError(`the phone did not fetch the file: ${error.refused}`, {
    code, retryable: code === "timeout" || code === "network" || code === "tooMany" || code === "notReady",
  });
}

export function phoneFileShell(bridge: Pick<Bridge, "request">, scope: string): FileShell {
  return {
    stage: async (attachmentId, _mimeType, signal): Promise<StagedPreview> => {
      const answer = await bridge.request("file.prepare", { scope, attachmentId }, { signal, deadlineMs: PREPARE_DEADLINE_MS })
        .catch((error: unknown) => { throw transportFault(error); });
      if ("fault" in answer) {
        const { retryAfter, ...fault } = answer.fault;
        throw new MutationRejectedError("the server did not give the file", { ...fault, retryAfterMs: retryAfterIn(retryAfter) });
      }
      const { hold, size, small } = answer;
      return {
        kind: "file",
        size,
        ...(small === undefined ? {} : { small }),
        release: () => { bridge.request("file.release", { scope, hold }).catch(() => {}); },
        read: async () => {
          const { b64 } = await bridge.request("file.read", { scope, hold }).catch((error: unknown) => { throw transportFault(error); });
          return new Blob([bytesOfBase64(b64)]);
        },
      };
    },
    save: async (attachmentId, filename) => {
      const { saved } = await bridge.request("file.save", { scope, attachmentId, filename }, { deadlineMs: DOCUMENT_DEADLINE_MS });
      return saved === "saved" ? true : saved === "cancelled" ? false : "not-saved";
    },
  };
}

/**
 * The reader's look on the phone: a press on a file of a listed type asks native to open it in the system's viewer
 * (`file.show`, the part's id alone); a file of any other type is saved, as the reader does with no look.
 */
export function phoneLook(bridge: Pick<Bridge, "request">, scope: string): HostLook {
  const look = async (_messageId: string, attachmentId: string): Promise<boolean> => {
    try {
      const { shown } = await bridge.request("file.show", { scope, attachmentId }, { deadlineMs: DOCUMENT_DEADLINE_MS });
      return shown === "shown";
    } catch {
      return false;
    }
  };
  return Object.assign(look, { shows: (mimeType: string) => SHOWN_TYPES.has(cleanMime(mimeType)) });
}
