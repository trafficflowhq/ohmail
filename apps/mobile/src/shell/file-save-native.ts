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

/**
 * The look's native half (`file-show.ts`): the cached copy under its plain name in a random folder inside the cache's
 * `shown` folder (the one folder Android's file provider grants a viewer, `ohmail_shell_files.xml`), the system's
 * viewer through the shell's module, and the copy's removal with its folder. Null where the module carries no viewer.
 */
export function nativeFileShow(http: FileHold, native: ShellNative | null): FileShowDeps | null {
  const show = native?.showDocument;
  if (!native || typeof show !== "function") return null;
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
