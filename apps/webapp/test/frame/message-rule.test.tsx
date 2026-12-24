/** @vitest-environment jsdom */
/**
 * WHAT OHMAIL SAYS WITHOUT BEING ASKED, HELD AS ONE RULE. A notice stands in the slot for one of three reasons
 * (`NOTICE_PURPOSE`): something failed that only the person can repair, a state changes what they can do right
 * now, or only they can answer. The answer to a press passes by itself. So a success is never a notice that
 * waits for a press, nothing outlives its truth, and a start of the app shows only what still needs the person.
 *
 * Two tables. The first is the slot's own: every kind names its case. The second walks the one feed that keeps
 * records of its own in the browser, the send machine, through the states of a letter over the real engine:
 * what stands in each, what ends it, and what a start of the app leaves. A new kind without a case, a letter
 * that went and still stands, or a record that tells an old success at the next start turns it red.
 */
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { useLayoutEffect, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MemoryMirrorStore,
  MutationRejectedError,
  OhmailEngine,
  type AbandonedMutation,
  type EngineAdapter,
} from "@ohmail/client-engine";
import { ComposerContext } from "@ohmail/app-logic/writing/composer-record";
import {
  EMPTY_COMPOSE,
  setComposerScope,
  writeComposeDraft,
  type MailSend,
} from "@ohmail/app-logic/writing/compose";
import {
  finishQueuedSend,
  REFUSAL_SETTLES_MS,
  rememberQueuedSend,
  sentCopyNotesKey,
  SENT_LINE_MS,
  useMailSend,
  type MailSendApi,
} from "@ohmail/app-logic/writing/mail-send";
import {
  NOTICE_CASES,
  NOTICE_PURPOSE,
  NOTICE_RANK,
  type NoticeKind,
  type NoticePurpose,
} from "../../../../packages/app/src/frame/notice-rank";
import { sendNotices } from "../../../../packages/app/src/mail/ground/send-notices";
import { useSaidByItsDraft } from "../../../../packages/app/src/mail/ground/said-by-draft";

const LETTER: MailSend = {
  kind: "mail_send",
  inReplyTo: null,
  mailboxId: "mailbox",
  to: [{ name: null, address: "ada@example.invalid" }],
  subject: "Offer",
  body: "Until Friday.",
};
const WORDS = { t: (key: string) => key, scheduleLabel: () => "" };
/** The letter's own row in Drafts, as the account holds it. */
const ROW = "draft-of-the-letter";
const NOW = new Date(Date.UTC(2026, 0, 5, 9)).toISOString();
const LATER = new Date(Date.UTC(2026, 0, 5, 9, 0, 5)).toISOString();
const draftRow = (more: Record<string, unknown> = {}) => ({
  id: ROW,
  accountId: "account",
  mailboxId: "mailbox",
  inReplyToMessageId: null,
  subject: "Offer",
  body: "Until Friday.",
  to: [{ name: null, address: "ada@example.invalid" }],
  cc: [],
  bcc: [],
  rationale: null,
  status: "draft",
  contentRevision: "first words",
  createdAt: NOW,
  updatedAt: NOW,
  ...more,
});
/** What the account's copy says of that row now: it is there, it holds other words, or it is gone. */
let told = 0;
const onDisk = (
  w: World,
  op: "create" | "update" | "delete",
  more?: Record<string, unknown>,
): Promise<void> =>
  w.store.applyChanges([
    {
      type: "draft",
      op,
      id: ROW,
      seq: ++told,
      updatedAt: NOW,
      entity: op === "delete" ? null : draftRow(more),
    },
  ] as never);

/** What stands in the slot: a notice's kind, and how many answers it asks for. */
type Said = readonly [kind: NoticeKind, answers: number];

/** The mail server of one row: how it takes a letter. `held`: its answer waits until it is let go. */
interface World {
  net: "online" | "offline" | "refuses" | "no copy";
  held: boolean;
  letGo: (() => void) | null;
  /** A sync's answer waits until it is let go, as the letter's does: the one that was in the air. */
  heldSync: boolean;
  /** A held sync has taken its answer and waits at the hold; the case presses with it in the air. */
  syncWaiting: boolean;
  syncLetGo: (() => void) | null;
  /** The account's line is down: its sync asks nothing, as offline does to the letter. */
  syncDown: boolean;
  /** The server names the letter's own row as the one that went, and through which version. */
  receipt: boolean;
  readonly delivered: string[];
  readonly store: MemoryMirrorStore;
  /** Whether the foot of the rail is in view (it is not on a place without it, such as Settings). */
  lineSeen: boolean;
  /** What the account holds of the row that this device has not synced yet: its next sync brings it. */
  readonly owed: unknown[];
  /** A start of the app: a window over a new engine on the same disk. */
  open(): Promise<Win>;
}

interface Win {
  readonly engine: OhmailEngine;
  readonly api: () => MailSendApi;
  readonly reports: string[];
  said(): Said[];
  /** The person's answer on the first notice that has one. */
  answer(): void;
  close(): void;
}

function world(mountedRow?: () => string | null): World {
  const delivered: string[] = [];
  const self: World = {
    net: "online",
    held: false,
    letGo: null,
    heldSync: false,
    syncWaiting: false,
    syncLetGo: null,
    syncDown: false,
    receipt: false,
    lineSeen: true,
    owed: [],
    delivered,
    store: new MemoryMirrorStore(),
    open: async () => {
      const adapter: EngineAdapter = {
        /* The account's answer to a sync: what it holds that this device has not seen yet, once —
           taken at the ask, and delivered when the case lets a held one go. */
        sync: async () => {
          if (self.syncDown) throw new Error("no line");
          const updates = self.owed.splice(0) as never;
          if (self.heldSync) {
            self.syncWaiting = true;
            await new Promise<void>((go) => (self.syncLetGo = go));
          }
          return {
            changes: { creates: [], updates, moves: [], deletes: [] },
            cursor: "0",
            hasMore: false,
            serverTime: new Date().toISOString(),
          };
        },
        fetchBody: async () => null,
        withdrawSend: async () => ({ outcome: "unsupported" }),
        mutate: async (mutation) => {
          if (self.net === "offline")
            throw new MutationRejectedError("Offline", { code: "network", retryable: true });
          /* A held answer comes when the case lets it: the letter is on its way meanwhile. */
          if (self.held) await new Promise<void>((go) => (self.letGo = go));
          if (self.net === "refuses")
            throw new MutationRejectedError("Refused", {
              status: 422,
              code: "mailbox_disabled",
              retryable: false,
              entityId: ROW,
            });
          if (mutation.kind !== "mail_send") throw new Error("Expected a letter");
          delivered.push(mutation.body);
          return {
            changes: [],
            seq: null,
            ...(self.receipt ? { sentDraftId: ROW, sentDraftThrough: told + 1 } : { sentDraftId: "delivered-draft" }),
            ...(self.net === "no copy"
              ? { sentCopy: "missing" as const, sentCopyReason: "too_big" as const }
              : {}),
          };
        },
      };
      const engine = new OhmailEngine({ store: self.store, adapter });
      const reports: string[] = [];
      let api: MailSendApi | undefined;
      const Window = () => {
        const machine = useMailSend(
          engine,
          null,
          (said) => void reports.push(said),
          WORDS,
          () => {},
          undefined,
          undefined,
          false,
          /* The mounted editor's bound row, as the app's composer binds it (compose.ts's
             `composeStillHolds` asks it when the shared recovery copy names no row). */
          mountedRow,
        );
        api = machine;
        /* The foot of the rail stands and is seen, as in the app. */
        const { mountLine } = machine;
        useLayoutEffect(() => mountLine(() => self.lineSeen), [mountLine]);
        return null;
      };
      const view = render(<Window />);
      /* A held answer would hold the start: that window stands while its letter is still on the way.
         A start whose sync finds the line down answers with the failure, and the window stands as it stands. */
      await act(async () => {
        if (self.held) void engine.start();
        else await engine.start().catch(() => undefined);
      });
      const notices = () =>
        sendNotices(
          WORDS.t,
          api!.line(),
          (row) => row.forEach((item) => api!.dismissLine(item.id)),
          (id) => api!.dismissLine(id),
        );
      return {
        engine,
        api: () => api!,
        reports,
        said: () => notices().map((notice): Said => [notice.kind, notice.acts?.length ?? 0]),
        answer: () =>
          act(() =>
            notices()
              .find((notice) => notice.acts?.length)
              ?.acts?.[0]?.onPress(),
          ),
        close: () => view.unmount(),
      };
    },
  };
  return self;
}

const press = async (win: Win, letter: MailSend = LETTER): Promise<void> => {
  await act(async () => {
    expect(win.api().send(letter, { handOff: () => {} })).toBe(true);
  });
};
/** The account's copy of the row changes elsewhere; this device learns of it at its next sync. */
const elsewhere = (w: World, more: Record<string, unknown>): void => {
  w.owed.push({ type: "draft", op: "update", id: ROW, seq: ++told, updatedAt: LATER, entity: draftRow(more) });
};

/**
 * A letter the mail server refused, heard by a window that has since gone. The press wrote the row before it sent,
 * and the account's copy says so afterwards: written again at a later time, with the words as they were `pressed`.
 */
const refusedBefore = async (w: World, pressed: Record<string, unknown> = {}): Promise<void> => {
  await onDisk(w, "create");
  w.net = "refuses";
  const win = await w.open();
  await press(win, { ...LETTER, draftId: ROW });
  await stands(win, [["notSent", 1]]);
  win.close();
  await onDisk(w, "update", { updatedAt: LATER, ...pressed });
};
const keptWith = (): string[] =>
  Object.keys(window.localStorage).filter((key) => key.includes(`draft:${ROW}`));
/** The refusal as if it had come `minutes` ago: past the time in which the row's version still follows the press. */
const aged = (minutes: number): void => {
  for (const key of keptWith()) {
    const kept = JSON.parse(window.localStorage.getItem(key)!) as { notSent: { at: string } };
    kept.notSent.at = new Date(Date.now() - minutes * 60_000).toISOString();
    window.localStorage.setItem(key, JSON.stringify(kept));
  }
};
const stands = (win: Win, said: readonly Said[]): Promise<void> =>
  waitFor(() => expect(win.said()).toEqual(said), { timeout: SENT_LINE_MS + 3000 });

interface Row {
  /** The state of a letter. */
  readonly state: string;
  readonly case: NoticePurpose;
  /** A window brought to that state. */
  readonly reach: (w: World) => Promise<Win>;
  /** What stands in it. */
  readonly stands: readonly Said[];
  /** What ends it: its own moment passing, the fact it states ending, or the person. */
  readonly ends: "time" | "fact" | "person";
  /** How that happens here; "time" needs nothing done. */
  readonly end?: (w: World, win: Win) => Promise<void>;
  /** What a start of the app shows of it. */
  readonly afterRestart: readonly Said[];
}

const ROWS: readonly Row[] = [
  {
    state: "a letter that waits for the connection",
    case: "state",
    reach: async (w) => {
      w.net = "offline";
      const win = await w.open();
      await press(win);
      return win;
    },
    /* "Not sent yet", with the way back to the letter. */
    stands: [["sending", 1]],
    ends: "fact",
    end: async (w) => {
      w.net = "online";
      await act(async () => void window.dispatchEvent(new Event("online")));
    },
    afterRestart: [["sending", 1]],
  },
  {
    state: "a letter that went",
    case: "state",
    reach: async (w) => {
      const win = await w.open();
      await press(win);
      await waitFor(() => expect(w.delivered).toHaveLength(1));
      return win;
    },
    /* "Sent to Ada", the line's own row for its moment: nothing to answer. */
    stands: [["sending", 0]],
    ends: "time",
    afterRestart: [],
  },
  {
    state: "a letter that went at the next start of the app",
    case: "state",
    reach: async (w) => {
      w.net = "offline";
      const before = await w.open();
      await press(before);
      await waitFor(() => expect(before.engine.pendingMutations()).toHaveLength(1));
      before.close();
      w.net = "online";
      w.held = true;
      const win = await w.open();
      await waitFor(() => expect(win.said()).toHaveLength(1));
      await waitFor(() => expect(w.letGo).not.toBeNull());
      await act(async () => w.letGo!());
      await waitFor(() => expect(w.delivered).toHaveLength(1));
      return win;
    },
    stands: [["sending", 0]],
    ends: "time",
    afterRestart: [],
  },
  {
    state: "a letter that went without its copy in Sent",
    case: "fault",
    reach: async (w) => {
      w.net = "no copy";
      const win = await w.open();
      await press(win);
      await waitFor(() => expect(w.delivered).toHaveLength(1));
      return win;
    },
    stands: [["sentCopy", 1]],
    ends: "person",
    end: async (_w, win) => win.answer(),
    afterRestart: [["sentCopy", 1]],
  },
  {
    state: "a letter that went with earlier words than its editor held",
    case: "fault",
    reach: async (w) => {
      rememberQueuedSend(sentCopyNotesKey(null), "waiting-letter", "window");
      finishQueuedSend(sentCopyNotesKey(null), "waiting-letter", "earlier");
      const win = await w.open();
      /* It stood in front of the slot: the next start does not say it again. */
      win.api().line()[0]?.onPresented?.();
      return win;
    },
    stands: [["sentCopy", 1]],
    ends: "person",
    end: async (_w, win) => win.answer(),
    afterRestart: [],
  },
  {
    state: "a letter the mail server refused",
    case: "fault",
    reach: async (w) => {
      await onDisk(w, "create");
      w.net = "refuses";
      const win = await w.open();
      await press(win, { ...LETTER, draftId: ROW });
      return win;
    },
    /* "Not sent", with why and the way back to the letter. The fact stays with the draft: a start that finds it
       unanswered says it again, until the letter is opened, sent, changed or thrown away. */
    stands: [["notSent", 1]],
    ends: "person",
    end: async (_w, win) => win.answer(),
    afterRestart: [["notSent", 1]],
  },
];

/** What may end a notice of each case: a state never waits for the person. */
const MAY_END: Record<NoticePurpose, ReadonlySet<Row["ends"]>> = {
  state: new Set(["time", "fact"]),
  fault: new Set(["fact", "person"]),
  question: new Set(["person"]),
};

afterEach(() => {
  setComposerScope(null);
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("what ohmail says without being asked", () => {
  it("every kind of the slot names the case it stands for", () => {
    const cases = Object.keys(NOTICE_CASES);
    for (const kind of Object.keys(NOTICE_RANK) as NoticeKind[]) {
      expect(cases, `the kind ${kind} names no case of the rule`).toContain(NOTICE_PURPOSE[kind]);
    }
    expect(Object.keys(NOTICE_PURPOSE).sort()).toEqual(Object.keys(NOTICE_RANK).sort());
  });

  it.each(ROWS)("$state: what stands, what ends it, what a start leaves", async (row) => {
    setComposerScope("window");
    writeComposeDraft(
      { ...EMPTY_COMPOSE, to: "ada@example.invalid", subject: "Offer", body: LETTER.body },
      null,
    );
    const first = world();
    const win = await row.reach(first);
    await stands(win, row.stands);
    for (const [kind] of row.stands) expect(NOTICE_PURPOSE[kind]).toBe(row.case);
    expect(MAY_END[row.case].has(row.ends), `${row.case} ended by ${row.ends}`).toBe(true);

    /* It ends as its case says, and then nothing stands and nothing is reported after it. */
    await row.end?.(first, win);
    await stands(win, []);
    expect(win.reports).toEqual([]);
    win.close();

    /* A start of the app in that state shows only what is still true. */
    window.localStorage.clear();
    setComposerScope("window");
    writeComposeDraft(
      { ...EMPTY_COMPOSE, to: "ada@example.invalid", subject: "Offer", body: LETTER.body },
      null,
    );
    const second = world();
    const reached = await row.reach(second);
    await stands(reached, row.stands);
    reached.close();
    second.held = false;
    const restarted = await second.open();
    await stands(restarted, row.afterRestart);
    expect(restarted.reports).toEqual([]);
    /* A letter that simply went leaves no mark of its own behind for a later start to tell. */
    if (row.case === "state" && row.afterRestart.length === 0) {
      expect(Object.keys(window.localStorage).filter((key) => key.includes(".send.notes."))).toEqual([]);
    }
    restarted.close();
    expect(second.delivered.length).toBeLessThanOrEqual(1);
  });

  it.each([
    [
      "it is sent",
      async (w: World) => {
        w.net = "online";
        const win = await w.open();
        await stands(win, [["notSent", 1]]);
        await press(win, { ...LETTER, draftId: ROW });
        await waitFor(() => expect(w.delivered).toHaveLength(1));
        await stands(win, []);
        win.close();
      },
    ],
    [
      "it is changed",
      async (w: World) => {
        const win = await w.open();
        await stands(win, [["notSent", 1]]);
        win.close();
        aged(REFUSAL_SETTLES_MS / 60_000 + 1);
        await onDisk(w, "update", { body: "Until Monday.", contentRevision: "other words" });
      },
    ],
    ["it is thrown away", async (w: World) => onDisk(w, "delete")],
  ] as const)("a refused letter says so at every start until %s", async (_how, ends) => {
    setComposerScope("window");
    const w = world();
    await refusedBefore(w);
    await ends(w);
    const later = await w.open();
    await stands(later, []);
    expect(later.reports).toEqual([]);
    expect(later.api().refused().size).toBe(0);
    expect(keptWith()).toEqual([]);
    later.close();
  });

  it("a refused letter is not forgotten while the press's own writes arrive, in whatever order", async () => {
    setComposerScope("window");
    const w = world();
    /* Words typed right before the press: this device's copy of the row learns of them only afterwards, and a
       save that was still on its way may arrive first, with words the press has since replaced. */
    await refusedBefore(w, { body: "Until Fri", contentRevision: "a save that was on its way" });
    const first = await w.open();
    await stands(first, [["notSent", 1]]);
    await act(async () => onDisk(w, "update", { body: LETTER.body, contentRevision: "the words as pressed" }));
    await stands(first, [["notSent", 1]]);
    first.close();
    for (const _start of [1, 2]) {
      const later = await w.open();
      await stands(later, [["notSent", 1]]);
      expect(later.api().refused().get(ROW)?.ended).toMatchObject({
        phase: "failed",
        code: "mailbox_disabled",
      });
      later.close();
    }
  });

  it("a refused letter that was opened leaves the line for good, and its draft goes on saying so", async () => {
    setComposerScope("window");
    const w = world();
    await refusedBefore(w);
    const win = await w.open();
    await stands(win, [["notSent", 1]]);
    await win.answer();
    await stands(win, []);
    expect(win.api().refused().has(ROW)).toBe(true);
    win.close();
    const later = await w.open();
    await stands(later, []);
    expect(later.reports).toEqual([]);
    expect(later.api().refused().get(ROW)?.ended).toMatchObject({
      phase: "failed",
      code: "mailbox_disabled",
    });
    later.close();
  });

  it("a refused letter is not forgotten when the device first syncs long after, and brings the words as pressed", async () => {
    setComposerScope("window");
    const w = world();
    /* The last words were typed and Send pressed; the server refused; the window closed before this device had
       synced since the press. */
    await onDisk(w, "create");
    w.net = "refuses";
    const heard = await w.open();
    await press(heard, { ...LETTER, draftId: ROW });
    await stands(heard, [["notSent", 1]]);
    heard.close();
    aged(REFUSAL_SETTLES_MS / 60_000 + 60);
    /* The next morning the first sync brings the row as the press wrote it: no change of the letter. */
    elsewhere(w, { updatedAt: LATER, contentRevision: "the words as pressed" });
    const morning = await w.open();
    await waitFor(() =>
      expect(morning.engine.confirmedDraft(ROW)?.contentRevision).toBe("the words as pressed"),
    );
    await stands(morning, [["notSent", 1]]);
    expect(morning.api().refused().has(ROW)).toBe(true);
    morning.close();
    const after = await w.open();
    await stands(after, [["notSent", 1]]);
    after.close();
  });

  it("a sync that was in the air at the refusal does not end the warning", async () => {
    setComposerScope("window");
    const w = world();
    /* The row is synced with earlier words, and a second sync starts: its answer is what the account
       held THEN, and waits — the one in the air while the letter is pressed and refused. */
    w.owed.push({
      type: "draft",
      op: "create",
      id: ROW,
      seq: ++told,
      updatedAt: NOW,
      entity: draftRow({ body: "Until Monday.", contentRevision: "the first sync" }),
    });
    const win = await w.open();
    await waitFor(() =>
      expect(win.engine.confirmedDraft(ROW)?.contentRevision).toBe("the first sync"),
    );
    w.heldSync = true;
    const inTheAir = win.engine.syncOnce();
    await waitFor(() => expect(w.syncWaiting).toBe(true));
    w.net = "refuses";
    await press(win, { ...LETTER, draftId: ROW });
    /* The refusal is heard while the sync is still in the air: the press goes out only after the
       paint, and this wait is the tick that lets it out — the note is kept before anything lands. */
    await waitFor(() => expect(win.api().refused().has(ROW)).toBe(true));
    /* The server wrote the press's words before it refused; the account's next sync brings them. */
    elsewhere(w, { body: LETTER.body, contentRevision: "the words as pressed" });
    await act(async () => {
      w.heldSync = false;
      w.syncLetGo?.();
      await inTheAir;
    });
    await stands(win, [["notSent", 1]]);
    win.close();
    /* Twelve hours later, with the account's line down: the warning stands, and the Drafts row says so. */
    aged(12 * 60);
    w.syncDown = true;
    const morning = await w.open();
    await stands(morning, [["notSent", 1]]);
    expect(morning.api().refused().get(ROW)?.ended).toMatchObject({
      phase: "failed",
      code: "mailbox_disabled",
    });
    morning.close();
    /* Reconnected, the start's own sync brings exactly the words the press wrote: still no change of
       the letter, and the warning stands. So does the one after. */
    w.syncDown = false;
    const later = await w.open();
    await waitFor(() =>
      expect(later.engine.confirmedDraft(ROW)?.contentRevision).toBe("the words as pressed"),
    );
    await stands(later, [["notSent", 1]]);
    expect(later.api().refused().has(ROW)).toBe(true);
    later.close();
    const after = await w.open();
    await stands(after, [["notSent", 1]]);
    after.close();
    /* Another device changes the words: the warning ends with the fact it stated. */
    aged(REFUSAL_SETTLES_MS / 60_000 + 1);
    elsewhere(w, { body: "Until Monday. Again.", contentRevision: "other words" });
    const changed = await w.open();
    await stands(changed, []);
    expect(changed.api().refused().size).toBe(0);
    expect(keptWith()).toEqual([]);
    changed.close();
  });

  it("a second refusal of the same letter raises one notice", async () => {
    setComposerScope("window");
    const w = world();
    /* The first press carried no row: the refusal names the row the send went to, under a key of
       its own. The letter is pressed again, this time from its draft, and refused again. */
    await onDisk(w, "create");
    w.net = "refuses";
    const win = await w.open();
    await press(win, { ...LETTER });
    await waitFor(() => expect(win.api().refused().has(ROW)).toBe(true));
    const firstKey = win.api().refused().get(ROW)?.key;
    expect(firstKey).toBeDefined();
    await press(win, { ...LETTER, draftId: ROW });
    /* The second press ends the first note, and the note it leaves says the first press too. */
    await waitFor(() => expect(win.api().refused().get(ROW)?.earlier).toContain(firstKey));
    /* The first press's change as the notice of given-up changes sees it: no row of its own, the
       key the send went under. */
    const first: AbandonedMutation = { key: firstKey, mutation: { kind: "mail_send" } } as AbandonedMutation;
    const says = (api: MailSendApi) =>
      renderHook(() => useSaidByItsDraft(), {
        wrapper: ({ children }: { children: ReactNode }) => (
          <ComposerContext.Provider value={{ mailSend: api } as never}>{children}</ComposerContext.Provider>
        ),
      }).result.current;
    /* The first press's change is said by the kept refusal: the notice of given-up changes leaves it out. */
    expect(says(win.api())(first)).toBe(true);
    /* Two different letters stay two: another letter's change is not said by this draft. */
    expect(
      says(win.api())({ key: "another letter", mutation: { kind: "mail_send" } } as AbandonedMutation),
    ).toBe(false);
    win.close();
    /* And after a restart the note on disk still says the first press. */
    const after = await w.open();
    expect(says(after.api())(first)).toBe(true);
    after.close();
  });

  it("a refusal that only a passing report said stands on the line as soon as the line is in view", async () => {
    setComposerScope("window");
    const w = world();
    await onDisk(w, "create");
    w.net = "refuses";
    w.lineSeen = false;
    const win = await w.open();
    await press(win, { ...LETTER, draftId: ROW });
    await waitFor(() => expect(win.api().stateOf("compose").phase).toBe("failed"));
    /* Back where the foot of the rail is: the fault stands there, it did not pass with its report. */
    w.lineSeen = true;
    await stands(win, [["notSent", 1]]);
    win.close();
  });

  it("a refusal said in the letter's own view of a window nobody looks at is not counted as shown", async () => {
    setComposerScope("window");
    /* The row the editor holds is bound, as the app's composer binds it: the refusal is asked about
       the letter's own view, and only the hidden document keeps it from being counted as shown. */
    const w = world(() => ROW);
    await onDisk(w, "create");
    w.net = "refuses";
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const win = await w.open();
    const unshow = win.api().showing("compose", () => true);
    await act(async () => {
      expect(win.api().send({ ...LETTER, draftId: ROW })).toBe(true);
    });
    await waitFor(() => expect(win.api().stateOf("compose").phase).toBe("failed"));
    unshow();
    win.close();
    hidden.mockRestore();
    const later = await w.open();
    await stands(later, [["notSent", 1]]);
    later.close();
  });

  it("a letter from before the start is named where it is refused", async () => {
    setComposerScope("window");
    const w = world();
    await onDisk(w, "create");
    w.net = "offline";
    const before = await w.open();
    await press(before, { ...LETTER, draftId: ROW });
    await waitFor(() => expect(before.engine.pendingMutations()).toHaveLength(1));
    before.close();
    w.net = "refuses";
    w.held = true;
    const win = await w.open();
    /* The line shows the letter on its way before the server's answer comes. */
    await waitFor(() => expect(win.said()).toHaveLength(1));
    await waitFor(() => expect(w.letGo).not.toBeNull());
    await act(async () => w.letGo!());
    await stands(win, [["notSent", 1]]);
    const ended = win.api().line().find((item) => item.state === "ended");
    expect(ended?.to, "whom the letter was for").not.toBeNull();
    expect(ended?.subject, "what it was about").toBe("Offer");
    win.close();
  });

  it("a restored refusal has a name from the row it left, with no reading of the line in between", async () => {
    setComposerScope("window");
    const w = world();
    await onDisk(w, "create");
    w.net = "offline";
    const before = await w.open();
    await press(before, { ...LETTER, draftId: ROW });
    await waitFor(() => expect(before.engine.pendingMutations()).toHaveLength(1));
    before.close();
    w.net = "refuses";
    w.held = true;
    const win = await w.open();
    /* No one reads the line before the answer: the restored press is known by no key, and the refusal
       names the row it left. */
    await waitFor(() => expect(w.letGo).not.toBeNull());
    await act(async () => w.letGo!());
    await stands(win, [["notSent", 1]]);
    const ended = win.api().line().find((item) => item.state === "ended");
    expect(ended?.to, "whom the letter was for").not.toBeNull();
    expect(ended?.subject, "what it was about").toBe("Offer");
    win.close();
  });

  it("a reply another window sent after the refusal is no more not sent, before the account's copy says so", async () => {
    const w = world();
    await onDisk(w, "create", { inReplyToMessageId: "parent" });
    await w.store.applyChanges([
      {
        type: "message", op: "create", id: "parent", seq: 1, updatedAt: NOW,
        entity: {
          id: "parent", mailboxId: "mailbox", threadId: "thread", subject: "Offer", from: LETTER.to![0], folder: "INBOX",
          labels: [], updatedAt: NOW,
        },
      },
    ] as never);
    const reply = async (win: Win): Promise<void> => {
      await act(async () => {
        const letter = { ...LETTER, inReplyTo: "parent", draftId: ROW };
        expect(win.api().send(letter, { surface: "inline", handOff: () => {} })).toBe(true);
      });
    };
    setComposerScope("second");
    const second = await w.open();
    setComposerScope("first");
    w.net = "refuses";
    const first = await w.open();
    await reply(first);
    await stands(first, [["notSent", 1]]);
    // The second window, open since before the refusal, sends the same row. Its receipt comes, the row does not yet.
    setComposerScope("second");
    w.net = "online";
    w.receipt = true;
    await reply(second);
    await waitFor(() => expect(second.engine.draftDeliveryConfirmed(ROW)).toBe(true));
    second.close();
    first.close();
    w.syncDown = true;
    setComposerScope("later");
    const later = await w.open();
    expect(later.engine.draftDeliveryConfirmed(ROW)).toBe(true);
    expect([later.api().refused().size, later.said().filter(([kind]) => kind === "notSent")]).toEqual([0, []]);
    later.close();
  });

  it("the window that heard a refusal is quiet once another window holds the receipt of the delivery", async () => {
    const w = world();
    await onDisk(w, "create");
    setComposerScope("second");
    const second = await w.open();
    setComposerScope("first");
    w.net = "refuses";
    const first = await w.open();
    await press(first, { ...LETTER, draftId: ROW });
    await stands(first, [["notSent", 1]]);
    setComposerScope("second");
    w.net = "online";
    w.receipt = true;
    await press(second, { ...LETTER, draftId: ROW });
    await waitFor(() => expect(second.engine.draftDeliveryConfirmed(ROW)).toBe(true));
    second.close();
    expect(first.engine.draftDeliveryConfirmed(ROW)).toBe(true);
    await waitFor(() => expect(first.said().filter(([kind]) => kind === "notSent")).toEqual([]));
    first.close();
  });

  it("the window that heard a refusal stops saying it once the letter went from elsewhere", async () => {
    setComposerScope("window");
    const w = world();
    await onDisk(w, "create");
    w.net = "refuses";
    const win = await w.open();
    await press(win, { ...LETTER, draftId: ROW });
    await stands(win, [["notSent", 1]]);
    elsewhere(w, { status: "sent" });
    await act(async () => win.engine.syncOnce());
    await stands(win, []);
    expect(keptWith()).toEqual([]);
    win.close();
  });
});
