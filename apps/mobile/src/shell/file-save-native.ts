/**
 * The save's native half (`file-save.ts`): the cached copy under a random name in the app's cache, the system's own
 * picker through the shell's module, and the copy's removal. The `*-native.ts` twin the node suite never imports.
 */
import * as Crypto from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";

import type { FileHold, FileHoldDeps } from "./file-hold";
import type { FileSaveDeps } from "./file-save";
import type { FileShowDeps } from "./file-show";
import type { ShellNative } from "./shell-port";

/** The side of a photo's small picture: twice the square it stands in. */
const SMALL_SIDE = 96;

/**
 * A photo drawn small (`file-hold.ts`): from a copy under a random name in the app's cache, encoded anew, so nothing of
 * the photo's own notes (its place, its camera) goes with it. Both files are removed whatever happened.
 */
export const nativeSmall: NonNullable<FileHoldDeps["small"]> = async (bytes) => {
  const copy = new File(Paths.cache, `small-${Crypto.randomUUID()}`);
  let drawn: string | null = null;
  try {
    copy.write(bytes);
    const image = await ImageManipulator.manipulate(copy.uri).resize({ width: SMALL_SIDE }).renderAsync();
    const saved = await image.saveAsync({ base64: true, compress: 0.7, format: SaveFormat.JPEG });
    drawn = saved.uri;
    return saved.base64 ?? null;
  } finally {
    for (const uri of [copy.uri, drawn]) {
      if (uri === null) continue;
      const file = new File(uri);
      if (file.exists) file.delete();
    }
  }
};

/** The deps over this phone, or null where the build's module carries no picker. */
export function nativeFileSave(http: FileHold, native: ShellNative | null): FileSaveDeps | null {
  const save = native?.saveDocument;
  if (!native || typeof save !== "function") return null;
  return {
    http,
    cache: async (bytes) => {
      const file = new File(Paths.cache, `save-${Crypto.randomUUID()}`);
      file.write(bytes);
      return file.uri;
    },
    pick: (uri, name, mime) => save.call(native, uri, name, mime),
    remove: async (uri) => {
      const file = new File(uri);
      if (file.exists) file.delete();
    },
  };
}

/** How old a leftover folder must be before it counts as abandoned: ten minutes. A younger one may still be under a viewer. */
const SHOWN_KEPT_MS = 10 * 60 * 1000;

/** The sweep runs once per start: the flag keeps the shell's repeated renders from asking again. */
let shownSwept = false;

/**
 * Removes the folders a force-quit app or a phone restart left in the cache's `shown` folder, with what is in them.
 * Only a folder older than ten minutes goes: a younger one may still be under a viewer. A folder the system gives no
 * time for counts as old. One that cannot be read or removed is skipped in silence and the rest are still removed;
 * nothing outside `shown` is touched, and a missing folder is no fault.
 */
export function clearStaleShownFolders(): void {
  try {
    const shown = new Directory(Paths.cache, "shown");
    if (!shown.exists) return;
    const now = Date.now();
    for (const entry of shown.list()) {
      try {
        const stamp = entry.info().modificationTime;
        if (typeof stamp === "number" && now - stamp < SHOWN_KEPT_MS) continue;
        entry.delete();
      } catch {
        // One folder that cannot be read or removed is left; the rest are still removed.
      }
    }
  } catch {
    // The cache or the `shown` folder is not there yet: nothing to remove.
  }
}

/**
 * The look's native half (`file-show.ts`): the cached copy under its plain name in a random folder inside the cache's
 * `shown` folder (the one folder Android's file provider grants a viewer, `ohmail_shell_files.xml`), the system's
 * viewer through the shell's module, and the copy's removal with its folder. Null where the module carries no viewer.
 */
export function nativeFileShow(http: FileHold, native: ShellNative | null): FileShowDeps | null {
  const show = native?.showDocument;
  if (!native || typeof show !== "function") return null;
  /* The folders a killed app left behind: swept once, after this frame, so the start is not held up. */
  if (!shownSwept) {
    shownSwept = true;
    setTimeout(clearStaleShownFolders, 0);
  }
  return {
    http,
    cache: async (bytes, name) => {
      const folder = new Directory(Paths.cache, "shown", Crypto.randomUUID());
      folder.create({ intermediates: true });
      const file = new File(folder, name);
      file.write(bytes);
      return file.uri;
    },
    show: (uri, mime) => show.call(native, uri, mime),
    remove: async (uri) => {
      const file = new File(uri);
      const folder = file.parentDirectory;
      if (file.exists) file.delete();
      if (folder.exists) folder.delete();
    },
  };
}
