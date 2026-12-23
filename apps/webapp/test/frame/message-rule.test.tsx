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
import { act, render, waitFor } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  MemoryMirrorStore,
  MutationRejectedError,
  OhmailEngine,
  type EngineAdapter,
} from "@ohmail/client-engine";
import {
  EMPTY_COMPOSE,
  setComposerScope,
  writeComposeDraft,
  type MailSend,
} from "@ohmail/app-logic/writing/compose";
import {
  finishQueuedSend,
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

const LETTER: MailSend = {
  kind: "mail_send",
  inReplyTo: null,
  mailboxId: "mailbox",
  to: [{ name: null, address: "ada@example.invalid" }],
  subject: "Offer",
  body: "Until Friday.",
};
const WORDS = { t: (key: string) => key, scheduleLabel: () => "" };

/** What stands in the slot: a notice's kind, and how many answers it asks for. */
type Said = readonly [kind: NoticeKind, answers: number];

/** The mail server of one row: how it takes a letter. `held`: its answer waits until it is let go. */
interface World {
  net: "online" | "offline" | "refuses" | "no copy";
  held: boolean;
  letGo: (() => void) | null;
  readonly delivered: string[];
  readonly store: MemoryMirrorStore;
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

function world(): World {
  const delivered: string[] = [];
  const self: World = {
    net: "online",
    held: false,
    letGo: null,
    delivered,
    store: new MemoryMirrorStore(),
    open: async () => {
      const adapter: EngineAdapter = {
        sync: async () => ({
          changes: { creates: [], updates: [], moves: [], deletes: [] },
          cursor: "0",
          hasMore: false,
          serverTime: new Date().toISOString(),
        }),
        fetchBody: async () => null,
        withdrawSend: async () => ({ outcome: "unsupported" }),
        mutate: async (mutation) => {
          if (self.net === "offline")
            throw new MutationRejectedError("Offline", { code: "network", retryable: true });
          if (self.net === "refuses")
            throw new MutationRejectedError("Refused", {
              status: 422,
              code: "mailbox_disabled",
              retryable: false,
            });
          if (mutation.kind !== "mail_send") throw new Error("Expected a letter");
          if (self.held) await new Promise<void>((go) => (self.letGo = go));
          delivered.push(mutation.body);
          return {
            changes: [],
            seq: null,
            sentDraftId: "delivered-draft",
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
        );
        api = machine;
        /* The foot of the rail stands and is seen, as in the app. */
        const { mountLine } = machine;
        useLayoutEffect(() => mountLine(() => true), [mountLine]);
        return null;
      };
      const view = render(<Window />);
      /* A held answer would hold the start: that window stands while its letter is still on the way. */
      await act(async () => {
        if (self.held) void engine.start();
        else await engine.start();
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

const press = async (win: Win): Promise<void> => {
  await act(async () => {
    expect(win.api().send(LETTER, { handOff: () => {} })).toBe(true);
  });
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
  /** What a start of the app shows of it. Left out where the app does not hold the rule yet. */
  readonly afterRestart?: readonly Said[];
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
      w.net = "refuses";
      const win = await w.open();
      await press(win);
      return win;
    },
    stands: [["notSent", 1]],
    ends: "person",
    end: async (_w, win) => win.answer(),
    /* A refusal is kept by its window only: after a start the letter is a draft and nothing says it was not
       sent. The rule asks for more; that is not built yet. */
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
    if (row.afterRestart === undefined) return;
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
});
