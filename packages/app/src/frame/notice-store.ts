/**
 * THE ONE NOTICE SLOT'S STORE. Every feed posts what is true for it now, under its own name, and a later post
 * of the same feed replaces its earlier one; the slot reads one list, ordered by `NOTICE_RANK` (the kit's
 * `slotOrder`). A feed that posts the same notices again with fresh callbacks changes nothing on screen: the
 * slot is told only when what it shows changed, and a press always reaches the feed's latest callback.
 */
import type { NoticeAct, SlotNotice } from "@ohmail/ui/base";
import { NOTICE_RANK, type FrameNotice } from "./contract.js";

interface FedNotice extends SlotNotice {
  readonly feed: string;
  readonly collapsible: boolean;
  readonly failedSendIds?: readonly string[];
  readonly onPresented?: () => void;
}

export interface NoticeStore {
  post(feed: string, notices: readonly FrameNotice[]): void;
  read(): readonly FedNotice[];
  subscribe(changed: () => void): () => void;
  /** The more a notice's last answer opened, as that notice says it now; null when none is open or it has left. */
  readMore(): ShownMore | null;
  confirmMore(): void;
  /** Closes the more that stands. */
  closeMore(): void;
}

/** A notice's more as the dialog draws it: the notice's sentence and line, and its rows. */
export interface ShownMore {
  readonly title: string;
  readonly line?: string;
  readonly rows: readonly string[];
  readonly confirmLabel?: string;
}

/** A notice's name in the slot: its kind, and its own id where one kind stands more than once. */
export const noticeId = (notice: FrameNotice): string =>
  notice.id ? `${notice.kind}:${notice.id}` : notice.kind;

/** What the slot draws of a notice, without its callbacks: two equal faces draw the same. */
function face(notices: readonly FrameNotice[]): string {
  return JSON.stringify(
    notices.map((n) => [
      n.kind,
      n.id,
      n.failedSendIds,
      n.title,
      n.hot,
      n.collapsible,
      n.line,
      n.compact,
      n.icon,
      n.progressPercent === null ? "indeterminate" : (n.progressPercent ?? "none"),
      n.acts?.map(({ label, actionId, busy, disabled, kind }) => [label, actionId, busy, disabled, kind]),
      n.more,
      Boolean(n.onPresented),
    ]),
  );
}

export function createNoticeStore(): NoticeStore {
  const latest = new Map<string, readonly FrameNotice[]>();
  const faces = new Map<string, string>();
  const told = new Set<() => void>();
  let snapshot: readonly FedNotice[] = [];
  /* The feed whose more is open and that notice's name in the slot, with what the dialog draws of it now. */
  let openFeed: { feed: string; id: string } | null = null;
  let more: ShownMore | null = null;
  const tell = () => {
    for (const changed of [...told]) changed();
  };
  /* What the dialog draws: the open notice in its own feed as it stands now; that feed gone closes it. */
  const opened = () => {
    if (!openFeed) return undefined;
    const { feed, id } = openFeed;
    return latest.get(feed)?.find((n) => noticeId(n) === id);
  };
  const readOpen = (): ShownMore | null => {
    const notice = opened();
    if (!notice?.more) return null;
    const next = {
      title: notice.title,
      line: notice.more.line ?? notice.line,
      rows: notice.more.rows,
      confirmLabel: notice.more.confirm?.label,
    };
    return more !== null && JSON.stringify(more) === JSON.stringify(next) ? more : next;
  };
  const openMore = (feed: string, shown: FrameNotice) => () => {
    const id = noticeId(shown);
    const current = latest.get(feed)?.find((notice) => noticeId(notice) === id);
    /* A late press of a notice that left or changed only opens what stands now under its own press. */
    if (!current?.title || !current?.more) return;
    if (current.title !== shown.title || current.more.label !== shown?.more?.label) return;
    openFeed = { feed, id };
    more = readOpen();
    tell();
  };

  const closeMore = () => {
    if (openFeed === null) return;
    openFeed = null;
    more = null;
    tell();
  };

  const press = (feed: string, shown: FrameNotice, index: number, label: string) => () => {
    const current = latest.get(feed)?.find((notice) => noticeId(notice) === noticeId(shown));
    const act = current?.acts?.[index];
    if (current?.title === shown.title && act?.label === label && !act.disabled && !act.busy) {
      act.onPress();
    }
  };
  const slotted = (feed: string, notice: FrameNotice): FedNotice => ({
    feed,
    collapsible: notice.collapsible ?? (notice.kind === "notSent" || notice.kind === "unsaved"),
    id: noticeId(notice),
    failedSendIds: notice.failedSendIds,
    rank: NOTICE_RANK[notice.kind],
    title: notice.title,
    progress: notice.kind === "firstSync",
    hot: notice.hot,
    line: notice.line,
    compact: notice.compact,
    icon: notice.icon,
    progressPercent: notice.progressPercent,
    ...(notice.onPresented
      ? {
          onPresented: () =>
            latest
              .get(feed)
              ?.find((n) => noticeId(n) === noticeId(notice))
              ?.onPresented?.(),
        }
      : {}),
    acts: answers(feed, notice),
  });
  /* Its answers as the slot presses them; its more, where it hands one, the last. */
  const answers = (feed: string, notice: FrameNotice): SlotNotice["acts"] => {
    const acts = (notice.acts ?? []).map((act, i): NoticeAct => ({
      ...act,
      onPress: press(feed, notice, i, act.label),
    }));
    if (notice.more) acts.push({ label: notice.more.label, onPress: openMore(feed, notice) });
    return acts.length ? (acts as unknown as SlotNotice["acts"]) : undefined;
  };

  return {
    post(feed, notices) {
      const now = face(notices);
      if (notices.length) latest.set(feed, notices);
      else latest.delete(feed);
      if (faces.get(feed) === now || (!notices.length && !faces.has(feed))) return;
      if (notices.length) faces.set(feed, now);
      else faces.delete(feed);
      snapshot = [...latest].flatMap(([name, list]) => list.map((notice) => slotted(name, notice)));
      more = readOpen();
      if (more === null) openFeed = null;
      tell();
    },
    read: () => snapshot,
    readMore: () => more,
    confirmMore() {
      const confirm = opened()?.more?.confirm;
      if (!confirm) return;
      closeMore();
      confirm.onPress();
    },
    closeMore,
    subscribe(changed) {
      told.add(changed);
      return () => told.delete(changed);
    },
  };
}
