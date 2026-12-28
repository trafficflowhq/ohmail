/**
 * A DRAFT'S FILES GO UP PIECE BY PIECE AND COME BACK WHOLE. The device's half of the files an account's server keeps for its
 * drafts ({@link DraftFilesDoor}). It works from memory alone: nothing is written to the device, and a file is known by the id
 * it got when it was picked, never by its name.
 */
import type { DraftFileDTO, DraftFileRef } from "@ohmail/wire";
import type { DraftFilesDoor } from "./draft-files-door.js";
import { MutationRejectedError } from "./types.js";

/**
 * Where one file of a letter stands. `waiting`: only in this window (no row yet, no connection, or the next try is due).
 * `coming`: another device is still handing it over.
 */
export type PickedState = "waiting" | "uploading" | "ready" | "refused" | "removing" | "coming";

export interface PickedFile {
  readonly id: string;
  readonly filename: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  /** `null` until the bytes were hashed. */
  readonly contentSha256: string | null;
  readonly state: PickedState;
  /** The server's code, only with `refused`. */
  readonly refusal: string | null;
  readonly received: number;
  readonly pieces: number | null;
  /** The draft's row named it: it is a file of the letter, whether this window picked it or not. */
  readonly told: boolean;
}

/** This server keeps no files of drafts. */
export const DRAFT_FILES_NONE = "draft_files_none";
const FIRST_WAIT_MS = 5_000;
const LONGEST_WAIT_MS = 10 * 60 * 1000;
/** Refusals no later try can change: the file ended on the server. */
const FOR_GOOD: ReadonlySet<string> = new Set(["draft_file_gone"]);
const NONE: readonly PickedFile[] = [];

type Held = { -readonly [K in keyof PickedFile]: PickedFile[K] } & {
  /** Let go once the file is on the server. */
  bytes: Uint8Array | null;
  /** The server was asked about it, so it may know it, answer or no answer. */
  asked: boolean;
  /** Ends its own calls: taken off, released, or the session over. */
  abort: AbortController;
  removal: Promise<void> | null;
  /** The change that made it whole; a row at least as new that does not name it has lost it too. */
  since: number | null;
};

interface Slot {
  readonly key: string;
  draftId: string | null;
  /** Taken off in this window: a row that still names one of them is older than the removal. */
  readonly off: Set<string>;
  files: Held[];
  view: readonly PickedFile[] | null;
  running: boolean;
  working: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  wait: number;
}

export interface DraftFilesUpOptions {
  uuid: () => string;
  /** What {@link DraftFilesUp.files} shows has changed. */
  changed: () => void;
  offline?: () => boolean;
  /** Bytes are on their way, or no longer: a host that is put to sleep asks its system for the time to finish. */
  onWorking?: (working: boolean) => void;
}

const codeOf = (err: unknown): string | null => (err instanceof MutationRejectedError ? err.code : null);

function base64Of(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

export function bytesOfBase64(base64: string): Uint8Array<ArrayBuffer> {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
  return bytes;
}

/** A call that ends with its signal, also where the transport does not listen to it. */
function until<T>(signal: AbortSignal, answer: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const end = (): void => reject(new Error("this call was given up"));
    if (signal.aborted) end();
    signal.addEventListener("abort", end, { once: true });
    answer.then(resolve, reject).finally(() => signal.removeEventListener("abort", end));
  });
}

/**
 * Is this the server's word about OUR file, and a possible one? Its bytes are let go on the word of such an answer, so a wrong
 * one is none: the upload waits and asks again.
 */
function aboutThis(f: Held, file: DraftFileDTO, pieceBytes: number): DraftFileDTO {
  const pieces = Math.max(1, Math.ceil(f.sizeBytes / pieceBytes));
  if (
    !Number.isSafeInteger(pieceBytes) || pieceBytes <= 0 || file.id !== f.id || file.sizeBytes !== f.sizeBytes
    || file.contentSha256 !== f.contentSha256 || file.pieces !== pieces || !Number.isSafeInteger(file.received)
    || file.received < 0 || file.received > pieces || file.ready !== (file.received === pieces)
  ) throw new Error("the server answered about another file");
  return file;
}

async function sha256Of(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class DraftFilesUp {
  private readonly slots = new Map<string, Slot>();
  private readonly ended = new AbortController();
  private keeps: Promise<boolean | null> | null = null;
  /** The last answer about the server itself; `null` until there was one. */
  private said: boolean | null = null;
  /** An editor asked: a question that got no answer is asked again when the server answers something else. */
  private owesAnswer = false;
  /** Editors that are gone while a file of theirs is still on its way. */
  private readonly leaving = new Set<string>();
  private saidWorking = false;

  constructor(
    private readonly door: DraftFilesDoor,
    private readonly o: DraftFilesUpOptions,
  ) {}

  /** A file picked in an editor (`slot`: the editor's own key). Its id is made here, once: the same bytes picked again are another file. */
  pick(slot: string, file: { filename: string; contentType: string; bytes: Uint8Array }): string {
    const id = this.o.uuid();
    if (this.stopped) return id;
    const at = this.slotOf(slot);
    at.files.push({
      id, filename: file.filename, contentType: file.contentType, sizeBytes: file.bytes.byteLength, contentSha256: null,
      state: "waiting", refusal: null, received: 0, pieces: null, bytes: file.bytes, asked: false,
      abort: new AbortController(), removal: null, told: false, since: null,
    });
    this.tell(at);
    this.kick(at);
    return id;
  }

  /**
   * A file the server took already, in a letter that comes from another window: it keeps its id, so one that was taken off since is
   * refused with the letter instead of coming back as a new file. `seq` says nothing here: the row decides once it names it, or the server at the press.
   */
  take(slot: string, file: { id: string; filename: string; contentType: string; sizeBytes: number; contentSha256: string }): void {
    if (this.stopped) return;
    const at = this.slotOf(slot);
    if (at.files.some((other) => other.id === file.id) || at.off.has(file.id)) return;
    at.files.push({
      id: file.id, filename: file.filename, contentType: file.contentType, sizeBytes: file.sizeBytes, contentSha256: file.contentSha256,
      state: "ready", refusal: null, received: 1, pieces: 1, bytes: null, asked: true, told: false,
      abort: new AbortController(), removal: null, since: null,
    });
    this.tell(at);
  }

  /** The editor's draft has its row on the server: what waits goes up. A slot never moves to another row. */
  bind(slot: string, draftId: string): void {
    if (this.stopped) return;
    const at = this.slotOf(slot);
    if (at.draftId !== null && at.draftId !== draftId) throw new Error("these files belong to another draft");
    at.draftId = draftId;
    this.kick(at);
  }

  /** The slot's files in the order they were picked; the same array until something changed. */
  files(slot: string): readonly PickedFile[] {
    const at = this.slots.get(slot);
    if (at === undefined) return NONE;
    return (at.view ??= at.files.map(({ bytes: _b, asked: _a, abort: _c, removal: _r, since: _s, ...shown }) => shown));
  }

  /**
   * What the draft's row says the server holds. One attached on another device joins the letter, one taken off there leaves it,
   * and neither is asked of the server here. A file of this window that no row has named yet stays while the row (`seq`, its last
   * change) is older than the upload.
   */
  told(slot: string, files: readonly DraftFileDTO[], seq: number | null = null): void {
    if (this.stopped) return;
    const at = this.slotOf(slot);
    const named = new Set(files.map((file) => file.id));
    let changed = false;
    for (const file of files) {
      const f = at.files.find((other) => other.id === file.id);
      if (f !== undefined) {
        f.told = true;
        if (f.state === "coming" && file.ready) { f.state = "ready"; f.received = file.received; changed = true; }
      } else if (!at.off.has(file.id)) {
        at.files.push({
          id: file.id, filename: file.filename, contentType: file.contentType, sizeBytes: file.sizeBytes, contentSha256: file.contentSha256,
          state: file.ready ? "ready" : "coming", refusal: null, received: file.received, pieces: file.pieces, bytes: null, asked: true,
          abort: new AbortController(), removal: null, told: true,
          since: null,
        });
        changed = true;
      }
    }
    const lost = (f: Held): boolean =>
      !named.has(f.id) && f.state !== "removing" && (f.told || (f.since !== null && seq !== null && seq >= f.since));
    const left = at.files.filter((f) => !lost(f));
    if (left.length !== at.files.length) {
      for (const f of at.files) if (!left.includes(f)) { f.abort.abort(); f.bytes = null; }
      at.files = left;
      changed = true;
    }
    if (changed) this.tell(at);
  }

  /** The checksum of a file the server has whole, whichever letter it is on; null when no such file is here. */
  wholeAs(id: string): string | null {
    for (const at of this.slots.values()) {
      const f = at.files.find((other) => other.id === id && other.state === "ready");
      if (f !== undefined) return f.contentSha256;
    }
    return null;
  }

  /** The slot's files as a press names them, in order; `null` while one of them is not whole on the server. */
  refs(slot: string): DraftFileRef[] | null {
    const refs: DraftFileRef[] = [];
    for (const f of this.slots.get(slot)?.files ?? []) {
      if (f.state !== "ready" || f.contentSha256 === null) return null;
      refs.push({ id: f.id, contentSha256: f.contentSha256 });
    }
    return refs;
  }

  /** Takes one file off. Resolves when the server confirmed it, or at once when it never heard of it. A refusal puts the file back and throws. */
  async remove(slot: string, id: string): Promise<void> {
    const at = this.slots.get(slot);
    const held = at?.files.find((f) => f.id === id);
    if (at === undefined || held === undefined) return;
    await (held.removal ??= this.takeOff(at, held).finally(() => {
      held.removal = null;
      this.leaveIfDone(at);
    }));
  }

  /** Does the account's server keep the files of drafts? Asked once; `null`: no answer yet, asked again by the next caller. */
  async kept(): Promise<boolean | null> {
    this.owesAnswer = true;
    const before = this.said;
    const now = this.stopped ? null : await this.asksKept();
    if (now !== before && now !== null && !this.stopped) this.o.changed();
    return now;
  }

  /** The answer {@link kept} got, for a reader that cannot wait. */
  keptNow(): boolean | null {
    return this.said;
  }

  /** The server answered something else just now: what waits for a connection goes on at once. What it refused stays refused. */
  wake(): void {
    if (this.owesAnswer && this.said === null) void this.kept();
    for (const at of this.slots.values()) {
      if (at.timer === null && !at.files.some((f) => f.state === "waiting")) continue;
      if (at.timer !== null) clearTimeout(at.timer);
      at.timer = null;
      this.kick(at);
    }
  }

  /** The editor turned to another letter, which stands in Drafts: what is on its way still arrives, then the slot is forgotten. */
  letGo(slot: string): void {
    const at = this.slots.get(slot);
    if (at === undefined) return;
    if (at.draftId !== null && at.files.some((f) => f.state === "waiting" || f.state === "uploading" || f.state === "removing")) this.leaving.add(slot);
    else this.release(slot);
  }

  /** A picked file the letter no longer shows without anybody having taken it off: its editor was emptied. The server is told nothing. */
  forget(slot: string, id: string): void {
    const at = this.slots.get(slot);
    const f = at?.files.find((other) => other.id === id);
    if (at === undefined || f === undefined) return;
    f.abort.abort();
    f.bytes = null;
    at.files = at.files.filter((other) => other !== f);
    this.tell(at);
  }

  /** Tries everything that waits again, now: the person pressed. */
  poke(): void {
    if (this.stopped) return;
    this.keeps = null;
    for (const at of this.slots.values()) {
      for (const f of at.files) {
        if (f.state === "refused" && !FOR_GOOD.has(f.refusal ?? "")) { f.state = "waiting"; f.refusal = null; at.view = null; }
      }
      if (at.timer !== null) clearTimeout(at.timer);
      at.timer = null;
      this.kick(at);
    }
  }

  /** The editor is gone or its letter went: forgets the slot's bytes and stops its transfers. Tells the server nothing. */
  release(slot: string): void {
    const at = this.slots.get(slot);
    if (at === undefined) return;
    this.slots.delete(slot);
    this.leaving.delete(slot);
    this.drop(at);
    this.sayWorking();
  }

  /** The session ended: every transfer is stopped, every byte forgotten, and nothing begun before writes or answers afterwards. */
  stop(): void {
    if (this.stopped) return;
    this.ended.abort();
    const all = [...this.slots.values()];
    this.slots.clear();
    for (const at of all) this.drop(at);
    this.sayWorking();
  }

  /** One whole file from the server, held to its size and checksum. Never a part of one. */
  async fetch(draftId: string, file: DraftFileDTO, signal?: AbortSignal): Promise<Uint8Array> {
    const abort = new AbortController();
    const end = (): void => abort.abort();
    const goOn = (): void => {
      if (this.stopped || signal?.aborted === true) {
        throw new MutationRejectedError("This file is no longer asked for.", { code: "stopped", retryable: false });
      }
    };
    goOn();
    this.ended.signal.addEventListener("abort", end);
    signal?.addEventListener("abort", end);
    try {
      const whole = new Uint8Array(file.sizeBytes);
      let at = 0;
      for (let piece = 0; piece < file.pieces; piece += 1) {
        const bytes = bytesOfBase64((await this.door.read(draftId, file.id, piece, abort.signal)).contentBase64);
        goOn();
        if (at + bytes.length > whole.length) throw this.notWhole();
        whole.set(bytes, at);
        at += bytes.length;
      }
      const sum = await sha256Of(whole);
      goOn();
      if (at !== whole.length || sum !== file.contentSha256) throw this.notWhole();
      return whole;
    } finally {
      this.ended.signal.removeEventListener("abort", end);
      signal?.removeEventListener("abort", end);
    }
  }

  private get stopped(): boolean {
    return this.ended.signal.aborted;
  }

  private notWhole(): MutationRejectedError {
    return new MutationRejectedError("This file did not come back whole.", { code: "draft_file_not_whole", retryable: false });
  }

  /** An editor that is gone is forgotten once nothing of it is on its way any more, a removal included. */
  private leaveIfDone(at: Slot): boolean {
    if (!this.leaving.has(at.key) || at.running) return false;
    if (at.files.some((f) => f.state === "waiting" || f.state === "uploading" || f.state === "removing")) return false;
    this.release(at.key);
    return true;
  }

  private slotOf(key: string): Slot {
    let at = this.slots.get(key);
    if (at === undefined) {
      at = {
        key, draftId: null, off: new Set(), files: [], view: null, running: false, working: false, timer: null, wait: FIRST_WAIT_MS,
      };
      this.slots.set(key, at);
    }
    return at;
  }

  private drop(at: Slot): void {
    for (const f of at.files) {
      f.abort.abort();
      f.bytes = null;
    }
    if (at.timer !== null) clearTimeout(at.timer);
    at.timer = null;
    at.working = false;
    at.files = [];
    at.view = null;
  }

  private alive(at: Slot): boolean {
    return !this.stopped && this.slots.get(at.key) === at;
  }

  /** Asked after EVERY await of an upload: the file is still this slot's, and still on its way. */
  private wanted(at: Slot, f: Held): boolean {
    return this.alive(at) && f.state === "uploading" && at.files.includes(f);
  }

  private tell(at: Slot): void {
    at.view = null;
    if (this.alive(at)) this.o.changed();
  }

  private sayWorking(): void {
    const working = [...this.slots.values()].some((at) => at.working);
    if (working === this.saidWorking) return;
    this.saidWorking = working;
    this.o.onWorking?.(working);
  }

  private kick(at: Slot): void {
    if (at.running || at.timer !== null || !this.alive(at)) return;
    at.running = true;
    void this.run(at);
  }

  /** The slot's one line: its files one after the other, until none waits or one has to be tried again later. */
  private async run(at: Slot): Promise<void> {
    let later: number | null = null;
    try {
      while (this.alive(at) && at.draftId !== null && globalThis.crypto?.subtle && this.o.offline?.() !== true) {
        const next = at.files.find((f) => f.state === "waiting");
        if (next === undefined) break;
        at.working = true;
        this.sayWorking();
        await this.bring(at, at.draftId, next);
        at.wait = FIRST_WAIT_MS;
      }
    } catch (err) {
      later = Math.max(at.wait, err instanceof MutationRejectedError ? err.retryAfterMs ?? 0 : 0);
      at.wait = Math.min(at.wait * 2, LONGEST_WAIT_MS);
    }
    at.running = false;
    if (!this.alive(at)) return;
    at.working = false;
    this.sayWorking();
    if (later === null && this.leaveIfDone(at)) return;
    if (later !== null) at.timer = setTimeout(() => { at.timer = null; this.kick(at); }, later);
  }

  /** One file, from wherever the server has it to whole. A refusal ends this file; anything else throws, and is tried again. */
  private async bring(at: Slot, draftId: string, f: Held): Promise<void> {
    f.state = "uploading";
    this.tell(at);
    try {
      const bytes = f.bytes!;
      const contentSha256 = f.contentSha256 ?? await sha256Of(bytes);
      if (!this.wanted(at, f)) return;
      f.contentSha256 = contentSha256;
      const keeps = await this.asksKept();
      if (!this.wanted(at, f)) return;
      if (keeps === null) throw new Error("the server did not say whether it keeps the files of drafts");
      if (!keeps) return this.refuse(at, f, DRAFT_FILES_NONE);

      const announce = async () => {
        const { answer } = await this.ask(f, (signal) => this.door.announce(draftId, {
          id: f.id, filename: f.filename, contentType: f.contentType, sizeBytes: f.sizeBytes, contentSha256,
        }, signal));
        return { file: aboutThis(f, answer.file, answer.pieceBytes), pieceBytes: answer.pieceBytes };
      };
      let { file, pieceBytes } = await announce();
      if (!this.wanted(at, f)) return;
      let early = false;
      while (!file.ready) {
        const piece = file.received;
        this.note(at, f, file);
        const part = bytes.subarray(piece * pieceBytes, (piece + 1) * pieceBytes);
        const body = { piece, contentBase64: base64Of(part), contentSha256: await sha256Of(part) };
        if (!this.wanted(at, f)) return;
        try {
          const said = await this.ask(f, (signal) => this.door.piece(draftId, f.id, body, signal));
          file = aboutThis(f, said.file, pieceBytes);
          if (file.ready) f.since = said.seq;
          early = false;
          // An answer that does not go on would be asked for ever.
          if (!file.ready && file.received <= piece) throw new Error("the server did not take the piece");
        } catch (err) {
          if (early || codeOf(err) !== "draft_file_piece_early" || !this.wanted(at, f)) throw err;
          early = true;
          ({ file, pieceBytes } = await announce());
        }
        if (!this.wanted(at, f)) return;
      }
      f.bytes = null;
      f.state = "ready";
      this.note(at, f, file);
    } catch (err) {
      if (!this.wanted(at, f)) return;
      if (err instanceof MutationRejectedError && !err.retryable) return this.refuse(at, f, err.code ?? "refused");
      f.state = "waiting";
      this.tell(at);
      throw err;
    }
  }

  /** `true` and `false` are remembered; no answer is asked for again with the next try. */
  private async asksKept(): Promise<boolean | null> {
    const asked = (this.keeps ??= this.door.kept().catch(() => null));
    const said = await asked;
    if (said === null) {
      if (this.keeps === asked) this.keeps = null;
    } else this.said = said;
    return said;
  }

  private ask<T>(f: Held, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
    f.asked = true;
    return until(f.abort.signal, call(f.abort.signal));
  }

  private note(at: Slot, f: Held, file: DraftFileDTO): void {
    f.received = file.received;
    f.pieces = file.pieces;
    this.tell(at);
  }

  private refuse(at: Slot, f: Held, code: string): void {
    f.state = "refused";
    f.refusal = code;
    this.tell(at);
  }

  private async takeOff(at: Slot, f: Held): Promise<void> {
    const before = f.state;
    // Its upload ends here. What is in the air may still arrive after the removal: the server keeps an id that was taken off as ended.
    f.state = "removing";
    f.abort.abort();
    f.abort = new AbortController();
    this.tell(at);
    if (f.asked && at.draftId !== null) {
      try {
        await until(f.abort.signal, this.door.remove(at.draftId, f.id, f.abort.signal));
      } catch (err) {
        if (!this.alive(at)) return;
        if (codeOf(err) !== "not_found" && codeOf(err) !== "draft_file_gone") {
          f.state = before === "uploading" ? "waiting" : before;
          this.tell(at);
          this.kick(at);
          throw err;
        }
      }
      if (!this.alive(at)) return;
    }
    f.bytes = null;
    at.off.add(f.id);
    at.files = at.files.filter((other) => other !== f);
    this.tell(at);
  }
}
