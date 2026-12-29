/**
 * THE LETTER'S FILE FOLDER, CLEARED ON THE PHONE. A folder a force-quit app or a phone restart left in the cache's
 * `shown` folder is removed with what is in it at the next start — but only one older than ten minutes, so a viewer
 * that may still be reading it stays. A folder the system gives no time for counts as old; one that refuses to be
 * read or removed is skipped in silence; nothing outside `shown` is touched; and a build whose module carries no
 * viewer never looks at the cache at all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FileHold } from "../src/shell/file-hold";
import type { ShellNative } from "../src/shell/shell-port";
import { clearStaleShownFolders, nativeFileShow } from "../src/shell/file-save-native";

vi.mock("expo-crypto", () => ({ randomUUID: () => "fixed-uuid" }));
vi.mock("expo-image-manipulator", () => ({ ImageManipulator: {}, SaveFormat: { JPEG: "jpeg" } }));

/* The phone's file system, replaced with a world the test seeds by hand. The shape follows the real module:
   a `Directory` and a `File`, a `Paths` with the cache, `list()`, `info()` and `delete()`. */
vi.mock("expo-file-system", () => {
  const entries = new Map<string, {
    isDir: boolean;
    modificationTime?: number;
    refuseInfo?: boolean;
    refuseDelete?: boolean;
  }>();
  const listed: string[] = [];
  const pathOf = (part: string | { uri: string }) =>
    (typeof part === "string" ? part : part.uri).replace(/^file:\/\//, "");
  const joined = (...parts: (string | { uri: string })[]) =>
    `file://${parts.map(pathOf).join("/").replace(/\/{2,}/g, "/")}`;
  const stampOf = (uri: string): { modificationTime?: number } => {
    const entry = entries.get(uri);
    if (entry === undefined || entry.refuseInfo === true) throw new Error("cannot read");
    return { modificationTime: entry.modificationTime };
  };
  class Directory {
    readonly uri: string;
    constructor(...parts: (string | Directory | File)[]) {
      this.uri = joined(...parts);
    }
    get name(): string {
      return this.uri.slice(this.uri.lastIndexOf("/") + 1);
    }
    get exists(): boolean {
      return entries.get(this.uri)?.isDir === true;
    }
    list(): (Directory | File)[] {
      listed.push(this.uri);
      if (!this.exists) throw new Error("no such directory");
      const prefix = `${this.uri}/`;
      const kids: (Directory | File)[] = [];
      for (const [uri, entry] of entries) {
        if (!uri.startsWith(prefix) || uri.slice(prefix.length).includes("/")) continue;
        kids.push(entry.isDir ? new Directory(uri) : new File(uri));
      }
      return kids;
    }
    info(): { modificationTime?: number } {
      return stampOf(this.uri);
    }
    delete(): void {
      const entry = entries.get(this.uri);
      if (entry === undefined || entry.refuseDelete === true) throw new Error("cannot delete");
      for (const uri of [...entries.keys()]) {
        if (uri === this.uri || uri.startsWith(`${this.uri}/`)) entries.delete(uri);
      }
    }
  }
  class File {
    readonly uri: string;
    constructor(...parts: (string | Directory | File)[]) {
      this.uri = joined(...parts);
    }
    get name(): string {
      return this.uri.slice(this.uri.lastIndexOf("/") + 1);
    }
    get parentDirectory(): Directory {
      return new Directory(this.uri.slice(0, this.uri.lastIndexOf("/")));
    }
    get exists(): boolean {
      return entries.get(this.uri)?.isDir === false;
    }
    write(): void {}
    info(): { modificationTime?: number } {
      return stampOf(this.uri);
    }
    delete(): void {
      const entry = entries.get(this.uri);
      if (entry === undefined || entry.refuseDelete === true) throw new Error("cannot delete");
      entries.delete(this.uri);
    }
  }
  return {
    Directory,
    File,
    Paths: { cache: "file:///cache", documentDirectory: "file:///documents" },
    entries,
    listed,
    reset: () => {
      entries.clear();
      listed.length = 0;
    },
  };
});

type Entry = { isDir: boolean; modificationTime?: number; refuseInfo?: boolean; refuseDelete?: boolean };
type FakeFs = { entries: Map<string, Entry>; listed: string[]; reset(): void };
const fs = (await import("expo-file-system")) as unknown as FakeFs;

const MINUTE = 60_000;
const hold = {} as unknown as FileHold;

/** A folder of the cache's `shown` folder holding one file, with the given time or none. */
function seedFolder(name: string, stamp: number | undefined, refuse: { refuseInfo?: boolean; refuseDelete?: boolean } = {}): string {
  fs.entries.set("file:///cache/shown", { isDir: true, modificationTime: Date.now() });
  const uri = `file:///cache/shown/${name}`;
  fs.entries.set(uri, { isDir: true, modificationTime: stamp, ...refuse });
  fs.entries.set(`${uri}/report.pdf`, { isDir: false, modificationTime: stamp });
  return uri;
}

beforeEach(() => { fs.reset(); });
afterEach(() => { fs.reset(); });

describe("the folders the viewer left behind", () => {
  it("removes the two folders older than ten minutes with what is in them, and keeps the one from a minute ago", () => {
    const first = seedFolder("first-left-behind", Date.now() - 11 * MINUTE);
    const second = seedFolder("second-left-behind", Date.now() - 40 * MINUTE);
    const young = seedFolder("young-one", Date.now() - MINUTE);
    clearStaleShownFolders();
    for (const gone of [first, second]) {
      expect(fs.entries.has(gone), gone).toBe(false);
      expect(fs.entries.has(`${gone}/report.pdf`), gone).toBe(false);
    }
    expect(fs.entries.has(young)).toBe(true);
    expect(fs.entries.has(`${young}/report.pdf`)).toBe(true);
  });

  it("does nothing when the cache has no shown folder yet", () => {
    fs.entries.set("file:///cache/keeper/kept.sqlite", { isDir: false, modificationTime: Date.now() - 120 * MINUTE });
    expect(() => clearStaleShownFolders()).not.toThrow();
    expect(fs.entries.size).toBe(1);
  });

  it("skips a folder that refuses to be read or removed, and still removes the rest", () => {
    const stubborn = seedFolder("stubborn-one", Date.now() - 11 * MINUTE, { refuseDelete: true });
    const unreadable = seedFolder("unreadable-one", Date.now() - 11 * MINUTE, { refuseInfo: true });
    const plain = seedFolder("plain-one", Date.now() - 11 * MINUTE);
    expect(() => clearStaleShownFolders()).not.toThrow();
    expect(fs.entries.has(stubborn)).toBe(true);
    expect(fs.entries.has(unreadable)).toBe(true);
    expect(fs.entries.has(plain)).toBe(false);
  });

  it("counts a folder the system gives no time for as old, and removes it", () => {
    const untimed = seedFolder("no-time-folder", undefined);
    clearStaleShownFolders();
    expect(fs.entries.has(untimed)).toBe(false);
  });

  it("leaves the cache alone in a build whose module carries no viewer", () => {
    const young = seedFolder("young-one", Date.now());
    expect(nativeFileShow(hold, null)).toBeNull();
    expect(nativeFileShow(hold, {} as unknown as ShellNative)).toBeNull();
    expect(fs.listed).toEqual([]);
    expect(fs.entries.has(young)).toBe(true);
  });

  it("sweeps the folder a first build with a viewer leaves, once the frame is drawn", async () => {
    const abandoned = seedFolder("left-behind", Date.now() - 11 * MINUTE);
    const deps = nativeFileShow(hold, { showDocument: async () => "shown" } as unknown as ShellNative);
    expect(deps).not.toBeNull();
    await vi.waitFor(() => {
      expect(fs.entries.has(abandoned)).toBe(false);
    });
  });
});