/**
 * THE PHONE PAGE'S FILE SHELL. A press on a letter's file names the part and its sender's name for it (`file.save`);
 * native fetches the part itself and hands it to the system's own picker, so the bytes never pass through this page.
 * A person who puts the picker away is not told anything; a save that failed says so. Looking at a file is native's
 * too (`phoneLook`): the system's own viewer, for the types it is asked to open; this page fetches no file to show it
 * and frames no PDF, so there is no `stage`.
 */
import type { FileShell } from "@ohmail/app-logic/reader/attachments";
import type { HostLook } from "@ohmail/app/reader";
import { cleanMime } from "../../src/shell/file-save";
import { SHOWN_TYPES } from "../../src/shell/file-show";
import type { Bridge } from "./bridge";

export function phoneFileShell(bridge: Bridge, scope: string): FileShell {
  return {
    save: async (attachmentId, filename) => {
      const { saved } = await bridge.request("file.save", { scope, attachmentId, filename });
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
      const { shown } = await bridge.request("file.show", { scope, attachmentId });
      return shown === "shown";
    } catch {
      return false;
    }
  };
  return Object.assign(look, { shows: (mimeType: string) => SHOWN_TYPES.has(cleanMime(mimeType)) });
}
