/**
 * A LETTER'S FILES, as the new screen takes them: a pick, a drop and the picture quality, admitted against the
 * ceiling the sending mailbox and the window agree on. The list itself lives in the composition (the letter's
 * `attachments`, held in memory only); this model reads it and hands back one whole list per change.
 *
 * The rules are 1.0.11's (`ComposeAttach`), carried whole:
 * - pictures are shrunk FIRST and the ceiling applies to the shrunk size;
 * - a file that cannot fit is refused on its size before its bytes are read;
 * - the same file twice (same name, same bytes) is a skip, not a second row;
 * - every commit is ONE list, made over the list as it stands at the commit, through the latest handler;
 * - a quality move re-encodes the pictures already on the letter from their PICKED bytes, never from an encode, and
 *   a re-encode that would cross the ceiling keeps the bytes the file was admitted with;
 * - a pick still being read holds Send (the screen reads `attaching`) and an app restart;
 * - nothing commits after the screen went away: a discarded letter stays discarded.
 */
import type { ComposeAttachment } from "@ohmail/wire";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { encodableImageType, type ImageQualityLevel } from "@ohmail/client-engine";
import {
  admit,
  readAsBase64,
  remainingRoom,
  requalified,
  same,
  totalBytes,
  type DroppedFile,
  type FilesNotes,
  type Picked,
  type Pictures,
} from "./file-rules.js";

import { useAttaching } from "./attaching.js";
import { encode, samePick, SOURCES } from "./picked-bytes.js";

export * from "./file-rules.js";

/** What the last pick or quality move said — the record `FilesNotes` — lives with the rules. */

const QUIET: FilesNotes = {
  refusedAt: null,
  refusedNames: [],
  unreadable: [],
  dropUnreadable: false,
  folders: [],
  twice: [],
  saved: null,
  qualityKept: null,
  scope: false,
};

export interface LetterFilesInput {
  readonly list: readonly ComposeAttachment[];
  /** The letter's files as last set, ahead of the screen: every change starts from them. */
  readonly now: () => readonly ComposeAttachment[];
  /** The composition's one setter for the letter's files. */
  readonly onList: (next: ComposeAttachment[]) => void;
  /** Once per accepted, non-empty pick or drop, before the bytes are read: the person's change — the reload's wait
   * ends, the old draft stays out. A cancelled dialog or a file refused at once says nothing. */
  readonly onStart?: () => void;
  readonly cap: number;
  readonly pictures: Pictures;
  /** The letter that owns a file pick can change without the composer unmounting. */
  readonly letterEpochNow?: () => number;
}

type FilePick = readonly (File | DroppedFile)[] | (() => Promise<readonly DroppedFile[] | null>);

export interface LetterFiles {
  /** The names still being read: Send waits for them. */
  readonly attaching: readonly string[];
  readonly notes: FilesNotes;
  /** The quality pictures go at; `none`: no control. */
  readonly level: ImageQualityLevel | "none";
  readonly used: number;
  add(pick: FilePick): Promise<void>;
  remove(at: number): void;
  setLevel(level: ImageQualityLevel): void;
}

/** The model's live reads: the list, the handler and the ceiling of the latest render, and whether it still stands. */
interface Live {
  readonly list: MutableRefObject<readonly ComposeAttachment[]>;
  readonly cap: MutableRefObject<number>;
  /** The letter's files now: `list` is what the screen shows of them. */
  latest(): readonly ComposeAttachment[];
  /** This letter's picks still being read: what one of them said stays until the last has landed. */
  readonly picks: MutableRefObject<Set<object>>;
  /** A pass checks it after every await; going away bumps it. */
  readonly gen: MutableRefObject<number>;
  readonly level: MutableRefObject<ImageQualityLevel | "none">;
  /** The shell's answer to an accepted pick, held to the latest render like the handlers beside it. */
  readonly onStart: MutableRefObject<(() => void) | undefined>;
  readonly setNotes: (next: FilesNotes | ((n: FilesNotes) => FilesNotes)) => void;
  readonly stands: () => boolean;
  /** One whole list, through the latest handler, never after the screen went away. */
  commit(next: readonly ComposeAttachment[]): void;
}

function useLive(input: LetterFilesInput, setNotes: Live["setNotes"]): Live {
  const list = useRef(input.list);
  list.current = input.list;
  const now = useRef(input.now);
  now.current = input.now;
  const picks = useRef(new Set<object>());
  const onList = useRef(input.onList);
  onList.current = input.onList;
  const onStart = useRef(input.onStart);
  onStart.current = input.onStart;
  const cap = useRef(input.cap);
  cap.current = input.cap;
  const mounted = useRef(true);
  const gen = useRef(0);
  const level = useRef<ImageQualityLevel | "none">("none");
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      gen.current += 1;
    };
  }, []);
  const stands = useCallback(() => mounted.current, []);
  const latest = useCallback(() => now.current(), []);
  const commit = useCallback((next: readonly ComposeAttachment[]) => {
    if (mounted.current) onList.current([...next]);
  }, []);
  /* One object for the model's life: every member is a ref or a stable call. */
  return useMemo(
    () => ({ list, cap, latest, picks, gen, level, onStart, setNotes, stands, commit }),
    [latest, setNotes, stands, commit],
  );
}

/** The pictures on the letter, re-encoded at `next` from their picked bytes, landed as one list. */
async function requalify(live: Live, pictures: Pictures, next: ImageQualityLevel): Promise<void> {
  if (pictures === "none") return;
  const mine = ++live.gen.current;
  const replacements = new Map<ComposeAttachment, Picked>();
  for (const a of live.latest()) {
    const source = SOURCES.get(a);
    if (!source) continue;
    const picture = await encode(source.blob, pictures, next);
    if (mine !== live.gen.current) return;
    let contentBase64: string;
    if (picture.blob === source.blob) {
      source.original ??= await readAsBase64(source.blob);
      contentBase64 = source.original;
    } else contentBase64 = await readAsBase64(picture.blob);
    if (mine !== live.gen.current) return;
    if (contentBase64 === a.contentBase64) {
      source.level = next;
      continue;
    }
    const attachment: ComposeAttachment = {
      filename: a.filename,
      contentType: picture.contentType,
      contentBase64,
    };
    SOURCES.set(attachment, { ...source, level: next });
    const compressed = picture.blob !== source.blob;
    replacements.set(a, {
      attachment,
      bytes: picture.blob.size,
      originalBytes: source.blob.size,
      compressed,
    });
  }
  if (mine !== live.gen.current || replacements.size === 0) return;
  const latest = live.latest();
  const cap = live.cap.current;
  const r = requalified(latest, replacements, cap);
  live.setNotes((n) => ({ ...n, qualityKept: r.kept ? cap : null, saved: r.saved }));
  if (r.list !== latest) live.commit(r.list);
}

/** One file of a pick, shrunk, refused on its size before its bytes are read, or skipped as a twin. */
async function readOne(
  live: Live,
  pictures: Pictures,
  at: ImageQualityLevel,
  file: File,
  picked: Picked[],
  said: { refuse(cap: number, filename: string): void; twice: string[] },
  accept: () => void,
  stillHere: () => boolean,
  signal: AbortSignal,
): Promise<void> {
  const picture = await encode(file, pictures, at);
  if (!stillHere()) return;
  const cap = live.cap.current;
  const filename = file.name || "attachment";
  if (picture.blob.size > remainingRoom(live.latest(), cap, picked, said.refuse))
    return said.refuse(cap, filename);
  /* The file is in — past every refusal at once, its bytes about to be read. Say the shell now, not at the end. */
  accept();
  const contentBase64 = await readAsBase64(picture.blob, signal);
  if (!stillHere()) return;
  const attachment: ComposeAttachment = { filename, contentType: picture.contentType, contentBase64 };
  if ([...live.latest(), ...picked.map((p) => p.attachment)].some((a) => same(a, attachment))) {
    said.twice.push(filename);
    return;
  }
  SOURCES.set(attachment, {
    blob: file,
    level: at,
    ...(picture.blob === file ? { original: contentBase64 } : {}),
  });
  picked.push({
    attachment,
    bytes: picture.blob.size,
    originalBytes: file.size,
    compressed: picture.blob !== file,
  });
}

/** A pick: every file read, then ONE commit over the list as it stands; every refusal said. */
async function intake(
  live: Live,
  pictures: Pictures,
  files: readonly (File | DroppedFile)[],
  stillHere: () => boolean,
  signal: AbortSignal,
): Promise<void> {
  const level = live.level.current;
  const at: ImageQualityLevel = level === "none" ? "original" : level;
  const unreadable: string[] = [];
  const folders: string[] = [];
  const refusedNames: string[] = [];
  let refusedAt: number | null = null;
  const said = {
    refuse: (c: number, filename: string): void => {
      refusedNames.push(filename);
      refusedAt = refusedAt === null ? c : Math.min(refusedAt, c);
    },
    twice: [] as string[],
  };
  const picked: Picked[] = [];
  /* The first file through the refusals: say the shell once that the pick is taken in — before the bytes are
     read, so the wait on a reload ends on the person's act, not on the reading. */
  let started = false;
  const accept = (): void => {
    if (started) return;
    started = true;
    live.onStart.current?.();
  };
  for (const source of files) {
    if (!stillHere()) return;
    const filename = source.name || "attachment";
    try {
      const deferred = "read" in source;
      if (deferred && source.state === "folder") {
        folders.push(filename);
        continue;
      }
      if (deferred) {
        const cap = live.cap.current;
        const keepsSize =
          pictures === "none" || at === "original" || encodableImageType(source.type) === null;
        if (
          source.state === "too_large" ||
          (source.state === "ok" &&
            keepsSize &&
            source.size > remainingRoom(live.latest(), cap, picked, said.refuse))
        ) {
          said.refuse(cap, filename);
          continue;
        }
      }
      const file = deferred ? await source.read(signal, stillHere) : source;
      if (!stillHere()) return;
      await readOne(live, pictures, at, file, picked, said, accept, stillHere, signal);
    } catch {
      unreadable.push(filename);
    }
  }
  if (!stillHere()) return;
  const latest = live.latest();
  const done = admit(latest, picked, live.cap.current);
  const commitCap = done.refusedAt;
  if (commitCap !== null) for (const filename of done.refusedNames) said.refuse(commitCap, filename);
  live.setNotes((n) => ({
    ...QUIET,
    refusedAt: n.refusedAt === null ? refusedAt : Math.min(n.refusedAt, refusedAt ?? n.refusedAt),
    refusedNames: [...n.refusedNames, ...refusedNames],
    unreadable: [...n.unreadable, ...unreadable],
    dropUnreadable: n.dropUnreadable,
    folders: [...n.folders, ...folders],
    twice: [...n.twice, ...said.twice, ...done.twice],
    saved: done.saved ?? n.saved,
  }));
  if (done.list === latest) return;
  live.commit(done.list);
  /* The quality moved while these were read: the whole list goes to the level chosen last, and Send waits for it. */
  const now = live.level.current;
  if (now !== level && now !== "none") await requalify(live, pictures, now);
}

/** The letter's files over the composition's list. */
export function useLetterFiles(input: LetterFilesInput): LetterFiles {
  const { list, pictures, letterEpochNow } = input;
  const [notes, setNotes] = useState<FilesNotes>(QUIET);
  const live = useLive(input, setNotes);
  const { attaching, begin } = useAttaching(live.stands);
  const fileScope = useRef<AbortController | null>(null);
  const letterEpoch = letterEpochNow?.();
  useLayoutEffect(() => {
    // What was said of the letter before is not said of this one.
    setNotes(QUIET);
    return () => {
      fileScope.current?.abort();
      fileScope.current = null;
      live.gen.current += 1;
      live.picks.current = new Set();
    };
  }, [letterEpoch, live]);
  const [level, setLevelState] = useState<ImageQualityLevel | "none">("none");

  /* The stored level, read after the first paint (no storage on a server render); a list left encoded at another
     level (a move made elsewhere) is brought to it once. */
  useEffect(() => {
    if (pictures === "none") return;
    const stored = pictures.level();
    live.level.current = stored;
    setLevelState(stored);
    const behind = live.latest().some((a) => {
      const s = SOURCES.get(a);
      return s !== undefined && s.level !== stored;
    });
    if (behind) void requalify(live, pictures, stored);
  }, [pictures, live]);

  const add = useCallback(
    async (pick: FilePick): Promise<void> => {
      if (!live.stands() || letterEpochNow?.() !== letterEpoch) return;
      const dropped = typeof pick === "function";
      if (!dropped && pick.length === 0) return;
      const pending = begin(dropped ? ["attachment"] : pick.map((file) => file.name || "attachment"));
      const signal = (fileScope.current ??= new AbortController()).signal;
      const stillHere = () => live.stands() && !signal.aborted && letterEpochNow?.() === letterEpoch;
      signal.addEventListener("abort", pending.end, { once: true });
      const picks = live.picks.current;
      if (picks.size === 0) setNotes(QUIET);
      picks.add(pending);
      try {
        const files = dropped ? await pick() : pick;
        if (!files?.length || !stillHere()) return;
        if (dropped) pending.setNames(files.map((file) => file.name || "attachment"));
        await intake(live, pictures, files, stillHere, signal);
      } catch (error) {
        if (!dropped) throw error;
        if (stillHere()) setNotes((n) => ({ ...n, dropUnreadable: true }));
      } finally {
        picks.delete(pending);
        signal.removeEventListener("abort", pending.end);
        pending.end();
      }
    },
    [begin, letterEpoch, letterEpochNow, live, pictures],
  );

  const remove = useCallback(
    (at: number): void => {
      const file = live.list.current[at];
      const latest = live.latest();
      // A picture shrunk since the screen drew it is still the one that was pressed.
      const taken = latest.find((a) => a === file) ?? latest.find((a) => file && samePick(a, file));
      if (taken) live.commit(latest.filter((a) => a !== taken));
    },
    [live],
  );

  const setLevel = useCallback(
    (next: ImageQualityLevel): void => {
      if (pictures === "none") return;
      pictures.setLevel(next);
      live.level.current = next;
      setLevelState(next);
      setNotes({ ...QUIET, scope: live.latest().length > 0 });
      const names = live.latest().map((attachment) => attachment.filename);
      const pending = begin(names.length > 0 ? names : ["attachment"]);
      void requalify(live, pictures, next).finally(pending.end);
    },
    [begin, pictures, live],
  );

  return { attaching, notes, level, used: totalBytes(list), add, remove, setLevel };
}
