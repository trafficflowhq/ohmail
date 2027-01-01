import type { EngineMessage, EngineMutation, FolderEntity } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import type { EntityReader, MutationRejectedError, PressVerdict } from "@ohmail/client-engine";
import {
  folderMoveRefusal,
  foldersToMoveInto,
  folderWaitingRefusal,
  moveIntoFolder,
  moveLettersIntoFolder,
  type FolderMoveWords,
} from "../../src/folder/move.js";

/** MOVE INTO ANY FOLDER: which folders a letter may go to, the one act a press sends, and what each answer says. */

const letter = (over: Partial<EngineMessage> = {}): EngineMessage =>
  ({ id: "m1", mailboxId: "mb", folder: "INBOX", subject: "Kiln", ...over }) as unknown as EngineMessage;
const folder = (id: string, name: string, over: Partial<FolderEntity> = {}): FolderEntity => ({
  id,
  name,
  mailboxId: "mb",
  mailbox: "mila@ex.example",
  ...over,
});

/** The test's mirror; a press the seam paints moves the letter in it, as the engine paints a move at once. */
function mirror(
  messages: EngineMessage[],
  folders: FolderEntity[],
): EntityReader & { paint(m: EngineMutation): void } {
  const by = new Map(messages.map((m) => [m.id, { ...m }]));
  return {
    paint: (m: EngineMutation) => {
      const held = m.kind === "move" ? by.get(m.messageId) : undefined;
      if (held && m.kind === "move")
        by.set(m.messageId, { ...held, folder: m.folder as EngineMessage["folder"] });
    },
    get: (type: string, id: string) => (type === "message" ? by.get(id) : undefined),
    list: (type: string) => (type === "message" ? [...by.values()] : type === "folder" ? folders : []),
    entries: () => [],
    version: () => 1,
    stampOf: () => 1,
    stampExcept: () => 1,
  } as unknown as EntityReader & { paint(m: EngineMutation): void };
}

const WORDS: FolderMoveWords = {
  moved: (name) => `Moved to ${name}.`,
  outdated: (by) => `${by} runs an older ohmail: update it there to move into folders.`,
  outdatedUnknown: () => "The install that organizes this mailbox runs an older ohmail: update it there.",
  nobody: () => "Nothing organizes this mailbox.",
  elsewhere: (by) => `${by} organizes this mailbox, so this move is made there.`,
  gone: (name) => `“${name}” is no longer on your mail server.`,
  busy: (name) => `“${name}” is being changed. Try again in a moment.`,
  making: (name) => `Moving to “${name}” once it’s made…`,
  notMade: (name) => `Nothing moved — “${name}” isn’t made yet.`,
  cannot: (name) => `This letter can't move to “${name}”.`,
  refused: () => "That didn't go through.",
  stayed: (count) => `${count} stayed.`,
  queued: (holder) => `Waiting for ${holder ?? "the organizer"}.`,
  waitingGone: (name) => `Not moved: the mailbox no longer lists “${name}”.`,
  waitingLetterGone: () => "Not moved: the message is no longer there.",
  waitingUnreadable: () => "Not moved: the organizer couldn't read the move.",
};

/**
 * The press seam over the test's mirror: the press is painted into the mirror before it answers (a refusal leaves it
 * as it was, the paint rolled back), and the filing door re-reads the facts after the answer, as the shell's does.
 */
function seam(
  answered: PressVerdict | ((m: EngineMutation) => PressVerdict),
  painted?: { paint(m: EngineMutation): void },
) {
  const sent: EngineMutation[] = [];
  const said: { sentence: string; undo: EngineMutation[] | null }[] = [];
  const steps: string[] = [];
  return {
    sent,
    said,
    steps,
    press: {
      dispatchPress: async (m: EngineMutation) => {
        sent.push(m);
        steps.push("press");
        const answer = typeof answered === "function" ? answered(m) : answered;
        if (answer.kind !== "refused") painted?.paint(m);
        steps.push("answer");
        return answer;
      },
      fileAndRefresh: <T>(dispatch: Promise<T>): Promise<T> => {
        const refresh = () => void steps.push("refresh");
        dispatch.then(refresh, refresh);
        return dispatch;
      },
      toastWithUndo: (sentence: string, inverses: readonly EngineMutation[]) =>
        said.push({ sentence, undo: [...inverses] }),
    },
    toast: (sentence: string) => said.push({ sentence, undo: null }),
  };
}

const refused = (code: string, details?: unknown): PressVerdict => ({
  kind: "refused",
  refusal: { code, details } as unknown as MutationRejectedError,
});

describe("which folders a letter may move into", () => {
  it("offers the folders of the letter's own mailbox, a folder being changed disabled, Junk and what is under it left out", () => {
    const folders = [
      folder("f1", "Workshops"),
      folder("f2", "Clients/Gartenlokal Rosa"),
      folder("f3", "Clients", { op: { kind: "rename", to: "Kunden" } }),
      folder("f4", "Junk"),
      folder("f5", "Junk/Old"),
      folder("f6", "Elsewhere", { mailboxId: "mb2" }),
    ];
    const m = letter();
    const offered = foldersToMoveInto(mirror([m], folders), m, { junkFolder: "Junk" });
    expect(offered.map((o) => [o.folder.name, o.disabled])).toEqual([
      ["Clients", true],
      ["Clients/Gartenlokal Rosa", false],
      ["Workshops", false],
    ]);
  });

  it("leaves out the folder the letter is in", () => {
    const m = letter({ folder: "Workshops" as EngineMessage["folder"] });
    const offered = foldersToMoveInto(mirror([m], [folder("f1", "Workshops"), folder("f2", "Archive")]), m, {
      junkFolder: null,
    });
    expect(offered.map((o) => o.folder.name)).toEqual(["Archive"]);
  });
});

describe("a move into a folder", () => {
  const into = folder("f2", "Clients/Gartenlokal Rosa");

  it("sends one move act with the folder's own path, and offers Undo back where the letter was", async () => {
    const m = letter();
    const world = mirror([m], [into]);
    // The press is painted before it answers: only a way back read before the press still names INBOX.
    const s = seam({ kind: "applied" }, world);
    const stood = await moveIntoFolder(s.press, world, s.toast, m, into, WORDS);
    expect(stood).toBe(true);
    expect(s.sent).toEqual([{ kind: "move", messageId: "m1", folder: "Clients/Gartenlokal Rosa" }]);
    expect(s.said).toEqual([
      { sentence: "Moved to Gartenlokal Rosa.", undo: [{ kind: "move", messageId: "m1", folder: "INBOX" }] },
    ]);
  });

  it("refused by an organizer that runs 1.0, names the machine to update, and offers no Undo", async () => {
    const m = letter();
    const s = seam(
      refused("organized_elsewhere", { reason: "organizer_outdated", by: { name: "Studio Mac" } }),
    );
    const stood = await moveIntoFolder(s.press, mirror([m], [into]), s.toast, m, into, WORDS);
    expect(stood).toBe(false);
    expect(s.said).toEqual([
      { sentence: "Studio Mac runs an older ohmail: update it there to move into folders.", undo: null },
    ]);
  });

  it("waits for the organizer where a reading install recorded it, and says so, with no Undo", async () => {
    const m = letter();
    const s = seam({ kind: "queued", wait: "organizer", holder: "Studio Mac" });
    expect(await moveIntoFolder(s.press, mirror([m], [into]), s.toast, m, into, WORDS)).toBe(false);
    expect(s.said).toEqual([{ sentence: "Waiting for Studio Mac.", undo: null }]);
  });

  it("a newer press for the same letter says nothing for this one", async () => {
    const m = letter();
    const s = seam({ kind: "silent" });
    expect(await moveIntoFolder(s.press, mirror([m], [into]), s.toast, m, into, WORDS)).toBe(true);
    expect(s.said).toEqual([]);
  });

  it.each([
    ["applied", { kind: "applied" }],
    ["queued", { kind: "queued", wait: "organizer", holder: "Studio Mac" }],
    ["refused", refused("conflict")],
  ] as [string, PressVerdict][])(
    "goes through the one filing door: the facts are read again after the answer (%s)",
    async (_, verdict) => {
      const m = letter();
      const world = mirror([m], [into]);
      const s = seam(verdict, world);
      await moveIntoFolder(s.press, world, s.toast, m, into, WORDS);
      await Promise.resolve();
      expect(s.steps).toEqual(["press", "answer", "refresh"]);
    },
  );

  it("the same folder pressed again while the first press stands is no second act and says one thing", async () => {
    const m = letter();
    const world = mirror([m], [into]);
    const s = seam({ kind: "applied" }, world);
    await moveIntoFolder(s.press, world, s.toast, m, into, WORDS);
    expect(await moveIntoFolder(s.press, world, s.toast, m, into, WORDS)).toBe(true);
    expect(s.sent).toHaveLength(1);
    expect(s.said.map((x) => x.sentence)).toEqual(["Moved to Gartenlokal Rosa."]);
  });
});

describe("several letters moved into a folder at once (a selection dropped on it, or moved by its menu)", () => {
  const into = folder("f2", "Clients");

  it("moves each letter of the folder's mailbox that stands elsewhere, says it once, and one Undo takes them all back", async () => {
    const letters = [
      letter({ id: "m1" }),
      letter({ id: "m2", folder: "Archive" as EngineMessage["folder"] }),
      letter({ id: "m3", folder: "Clients" as EngineMessage["folder"] }),
      letter({ id: "m4", mailboxId: "mb2" }),
    ];
    const world = mirror(letters, [into, folder("f3", "Archive")]);
    const s = seam({ kind: "applied" }, world);
    const stood = await moveLettersIntoFolder(s.press, world, s.toast, ["m1", "m2", "m3", "m4"], into, WORDS);
    expect(stood).toBe(true);
    expect(s.sent).toEqual([
      { kind: "move", messageId: "m1", folder: "Clients" },
      { kind: "move", messageId: "m2", folder: "Clients" },
    ]);
    expect(s.said).toEqual([
      {
        sentence: "Moved to Clients.",
        undo: [
          { kind: "move", messageId: "m1", folder: "INBOX" },
          { kind: "move", messageId: "m2", folder: "Archive" },
        ],
      },
    ]);
  });

  it("says a refusal once and offers no Undo", async () => {
    const letters = [letter({ id: "m1" }), letter({ id: "m2" })];
    const s = seam(refused("no_such_folder"));
    expect(
      await moveLettersIntoFolder(s.press, mirror(letters, [into]), s.toast, ["m1", "m2"], into, WORDS),
    ).toBe(false);
    expect(s.said).toEqual([{ sentence: "“Clients” is no longer on your mail server.", undo: null }]);
  });

  const back = (id: string) => ({ kind: "move", messageId: id, folder: "INBOX" });
  const waits = { kind: "queued", wait: "organizer", holder: "studio-mac" } as unknown as PressVerdict;
  it.each([
    ["refused", { m2: refused("not_found") }, "Moved to Clients. 1 stayed.", ["m1", "m3"]],
    ["waiting", { m2: waits }, "Moved to Clients. Waiting for studio-mac.", ["m1", "m3"]],
    [
      "refused and one waiting",
      { m1: refused("not_found"), m2: waits },
      "Moved to Clients. 1 stayed. Waiting for studio-mac.",
      ["m3"],
    ],
  ] as const)(
    "with one %s, the letters that went say so and keep their Undo",
    async (_, held, sentence, went) => {
      const letters = ["m1", "m2", "m3"].map((id) => letter({ id }));
      const world = mirror(letters, [into]);
      const s = seam(
        (m) =>
          (held as Record<string, PressVerdict>)[(m as { messageId: string }).messageId] ?? {
            kind: "applied",
          },
        world,
      );
      expect(await moveLettersIntoFolder(s.press, world, s.toast, ["m1", "m2", "m3"], into, WORDS)).toBe(
        false,
      );
      expect(s.said).toEqual([{ sentence, undo: went.map(back) }]);
    },
  );
});

/** The mirror's changes as the engine tells them: `change()` tells every listener. */
function watched() {
  const listeners = new Set<() => void>();
  return {
    watch: (changed: () => void) => {
      listeners.add(changed);
      return () => void listeners.delete(changed);
    },
    change: () => {
      for (const l of [...listeners]) l();
    },
    listening: () => listeners.size,
  };
}

describe("a move into a folder the person just made", () => {
  it("is offered, and a rename or delete standing on a folder still is not", () => {
    const folders = [
      folder("f1", "test", { op: { kind: "create" } }),
      folder("f2", "Travel/test", { op: { kind: "create" } }),
      folder("f3", "Old", { op: { kind: "delete" } }),
      folder("f4", "Failed", { op: { kind: "create", error: "refused" } }),
    ];
    const m = letter();
    const offered = foldersToMoveInto(mirror([m], folders), m, { junkFolder: null });
    expect(offered.map((o) => [o.folder.name, o.disabled])).toEqual([
      ["Failed", true],
      ["Old", true],
      ["test", false],
      ["Travel/test", false],
    ]);
  });

  it("waits for the mail server to make it, then moves with one Undo, and never says it cannot", async () => {
    const m = letter();
    const made = folder("f1", "Travel/test", { op: { kind: "create" } });
    const folders = [made];
    const world = mirror([m], folders);
    const s = seam({ kind: "applied" }, world);
    const w = watched();
    const going = moveIntoFolder(s.press, world, s.toast, m, made, WORDS, w.watch);
    await Promise.resolve();
    expect(s.sent).toEqual([]);
    expect(s.said).toEqual([{ sentence: "Moving to “test” once it’s made…", undo: null }]);
    // The organizer made it: the command left the folder.
    folders[0] = folder("f1", "Travel/test");
    w.change();
    expect(await going).toBe(true);
    expect(s.sent).toEqual([{ kind: "move", messageId: "m1", folder: "Travel/test" }]);
    expect(s.said.at(-1)).toEqual({
      sentence: "Moved to test.",
      undo: [{ kind: "move", messageId: "m1", folder: "INBOX" }],
    });
    expect(w.listening()).toBe(0);
  });

  it("several letters dropped on it wait once and move together", async () => {
    const a = letter({ id: "a" });
    const b = letter({ id: "b" });
    const folders = [folder("f1", "test", { op: { kind: "create" } })];
    const world = mirror([a, b], folders);
    const s = seam({ kind: "applied" }, world);
    const w = watched();
    const going = moveLettersIntoFolder(s.press, world, s.toast, ["a", "b"], folders[0]!, WORDS, w.watch);
    await Promise.resolve();
    expect(s.sent).toEqual([]);
    folders[0] = folder("f1", "test");
    w.change();
    expect(await going).toBe(true);
    expect(s.sent.map((m) => m.kind === "move" && m.messageId)).toEqual(["a", "b"]);
    expect(s.said.map((x) => x.sentence)).toEqual(["Moving to “test” once it’s made…", "Moved to test."]);
  });

  /** Letters `a` and `b`, a folder still being made, another that is there and a second one still being made. */
  function waiting() {
    const folders = [
      folder("f1", "test", { op: { kind: "create" } }),
      folder("f2", "Archive"),
      folder("f3", "later", { op: { kind: "create" } }),
    ];
    const world = mirror([letter({ id: "a" }), letter({ id: "b" })], folders);
    const s = seam({ kind: "applied" }, world);
    const w = watched();
    const move = (ids: string[], at: number) =>
      moveLettersIntoFolder(s.press, world, s.toast, ids, folders[at]!, WORDS, w.watch);
    const make = (at: number) => {
      folders[at] = folder(folders[at]!.id, folders[at]!.name);
      w.change();
    };
    const places = () => ["a", "b"].map((id) => world.get<EngineMessage>("message", id)?.folder);
    /** The mail server refuses the create: the folder goes with it. */
    const refuse = (at: number) => {
      folders.splice(at, 1);
      w.change();
    };
    return { world, s, w, move, make, refuse, places };
  }

  it("gives way to a later move of the same letter to a folder that is there; the others still go", async () => {
    const { s, w, move, make, places } = waiting();
    const older = move(["a", "b"], 0);
    expect(await move(["a"], 1)).toBe(true);
    w.change();
    make(0);
    expect(await older, "it does not answer for the letter it left to the later one").toBe(false);
    expect(places()).toEqual(["Archive", "test"]);
    expect(s.said.map((x) => x.sentence)).toEqual([
      "Moving to “test” once it’s made…",
      "Moved to Archive.",
      "Moved to test.",
    ]);
  });

  it("is over for a letter that left, also when Undo puts it back where it was", async () => {
    const { world, s, w, move, make, places } = waiting();
    const older = move(["a"], 0);
    await move(["a"], 1);
    w.change();
    world.paint({ kind: "move", messageId: "a", folder: "INBOX" });
    w.change();
    make(0);
    expect(await older).toBe(false);
    expect(places()).toEqual(["INBOX", "INBOX"]);
    expect(s.said.map((x) => x.sentence)).toEqual(["Moving to “test” once it’s made…", "Moved to Archive."]);
  });

  it.each([
    ["the older folder is made first", [0, 2]],
    ["the newer folder is made first", [2, 0]],
  ])("of two moves that both wait, the later one takes the letter: %s", async (_name, order) => {
    const { s, w, move, make, places } = waiting();
    const both = [move(["a", "b"], 0), move(["a"], 2)];
    for (const at of order) make(at);
    expect(await Promise.all(both)).toEqual([false, true]);
    expect(places()).toEqual(["later", "test"]);
    expect(s.sent.filter((m) => m.kind === "move" && m.messageId === "a")).toHaveLength(1);
    expect(w.listening(), "neither listens any more").toBe(0);
  });

  it("pressed twice for the same folder sends one move and says once where the letter went", async () => {
    const { s, move, make } = waiting();
    const both = [move(["a"], 0), move(["a"], 0)];
    make(0);
    expect(await Promise.all(both)).toEqual([false, true]);
    expect(s.sent).toHaveLength(1);
    expect(s.said.filter((x) => x.sentence === "Moved to test.")).toHaveLength(1);
  });

  it("answers no to both of two presses for a folder that is then not made, and says so once", async () => {
    const { s, move, refuse } = waiting();
    const both = [move(["a", "b"], 0), move(["a", "b"], 0)];
    refuse(0);
    expect(await Promise.all(both), "what was picked stays picked").toEqual([false, false]);
    expect(s.said.filter((x) => x.sentence === "Nothing moved — “test” isn’t made yet.")).toHaveLength(1);
  });

  it("has nothing to say when its folder is not made and no letter was left to it", async () => {
    const { s, w, move, refuse } = waiting();
    const older = move(["a"], 0);
    await move(["a"], 1);
    w.change();
    const said = s.said.length;
    refuse(0);
    expect(await older).toBe(false);
    expect(s.said).toHaveLength(said);
  });

  it("says plainly when the mail server did not make it, and sends nothing", async () => {
    const m = letter();
    const folders = [folder("f1", "test", { op: { kind: "create" } })];
    const world = mirror([m], folders);
    const s = seam({ kind: "applied" }, world);
    const w = watched();
    const going = moveIntoFolder(s.press, world, s.toast, m, folders[0]!, WORDS, w.watch);
    await Promise.resolve();
    // A refused create takes its folder with it.
    folders.splice(0, 1);
    w.change();
    expect(await going).toBe(false);
    expect(s.sent).toEqual([]);
    expect(s.said.at(-1)?.sentence).toBe("Nothing moved — “test” isn’t made yet.");
  });

  it("says why a folder takes no move now, in plain words, and sends nothing", async () => {
    const m = letter();
    for (const [standing, said] of [
      [
        folder("f1", "Clients", { op: { kind: "rename", to: "Kunden" } }),
        "“Clients” is being changed. Try again in a moment.",
      ],
      [folder("f9", "Gone"), "“Gone” is no longer on your mail server."],
    ] as const) {
      const world = mirror([m], standing.name === "Gone" ? [] : [standing]);
      const s = seam({ kind: "applied" }, world);
      expect(await moveIntoFolder(s.press, world, s.toast, m, standing, WORDS)).toBe(false);
      expect(s.sent).toEqual([]);
      expect(s.said).toEqual([{ sentence: said, undo: null }]);
    }
  });
});

describe("what the waiting list says of a move the organizer refused", () => {
  const name = "Clients/Gartenlokal Rosa";
  it.each([
    ["no_such_folder", "Not moved: the mailbox no longer lists “Gartenlokal Rosa”."],
    ["no_such_message", "Not moved: the message is no longer there."],
    ["invalid_payload", "Not moved: the organizer couldn't read the move."],
    ["stale", "That didn't go through."],
    [null, "That didn't go through."],
  ] as [string | null, string][])("%s", (reason, sentence) => {
    expect(folderWaitingRefusal(reason, name, WORDS)).toBe(sentence);
  });
});

describe("what a refused move says", () => {
  const name = "Clients/Gartenlokal Rosa";
  it.each([
    [
      refused("organized_elsewhere", { reason: "organizer_outdated", by: { name: "Studio Mac" } }),
      "Studio Mac runs an older ohmail: update it there to move into folders.",
    ],
    [
      refused("organized_elsewhere", { reason: "organizer_outdated" }),
      "The install that organizes this mailbox runs an older ohmail: update it there.",
    ],
    [refused("organized_elsewhere", { reason: "no_organizer" }), "Nothing organizes this mailbox."],
    [
      refused("organized_elsewhere", { by: { name: "Studio Mac" } }),
      "Studio Mac organizes this mailbox, so this move is made there.",
    ],
    [refused("no_such_folder"), "“Gartenlokal Rosa” is no longer on your mail server."],
    [refused("conflict"), "“Gartenlokal Rosa” is being changed. Try again in a moment."],
    [refused("not_found"), "This letter can't move to “Gartenlokal Rosa”."],
    [refused("validation_failed"), "That didn't go through."],
    [{ kind: "refused", refusal: undefined } as PressVerdict, "That didn't go through."],
  ])("%#", (verdict, sentence) => {
    expect(folderMoveRefusal(verdict.kind === "refused" ? verdict.refusal : undefined, name, WORDS)).toBe(
      sentence,
    );
  });
});
