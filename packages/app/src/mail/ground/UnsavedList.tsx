"use client";

/** The pending changes card and the review dialog share the same outbox rows. */
import { Fragment, createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import type { AbandonedMutation, MutationResult, QueuedChange } from "@ohmail/client-engine";
import { Dialog, WaitRow } from "@ohmail/ui/base";
import { isMissingOutboxTarget, useEngine } from "@ohmail/app-logic/engine";
import { copyRefused } from "@ohmail/app-logic/mail-state/mail-state";
import { useMailState } from "@ohmail/app-logic/mail-state";
import { pressVerdict } from "@ohmail/app-logic/press";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import { discardUnsavedChange } from "@ohmail/app-logic/writing/mail-send";
import { useSendRelease } from "@ohmail/app-logic/writing/send-release";
import { useLocale, useText } from "../../text/index.js";
import { useUntoldChanges } from "./said-by-draft.js";

type Translate = (key: string, values?: Record<string, string | number>) => string;
/** What a press came to, by the row it was about. */
type Said = { readonly id: string; readonly message: string };
type Answer = "retry" | "discard";

/**
 * WHAT THE PERSON WAS DOING, in their words: an explicit map (a computed key would throw for a verb with no words, on
 * the one surface that exists because something already went wrong); an unlisted verb takes the generic sentence.
 */
const KIND_LABELS = new Map<string, string>(
  Object.entries({
    move: "unsavedKindMove",
    message_delete: "unsavedKindDelete",
    triage_set: "unsavedKindTriage",
    screener_decide: "unsavedKindScreener",
    mark_seen: "unsavedKindRead",
    feed_mark_seen: "unsavedKindRead",
    mail_send: "unsavedKindSend",
    draft_save: "unsavedKindDraft",
    draft_discard: "unsavedKindDraftDiscard",
    draft_accept: "unsavedKindDraft",
    draft_schedule_cancel: "unsavedKindSchedule",
    tag_assign: "unsavedKindTag",
    tag_create: "unsavedKindTag",
    tag_rename: "unsavedKindTag",
    tag_recolor: "unsavedKindTag",
    tag_delete: "unsavedKindTag",
    folder_create: "unsavedKindFolder",
    folder_rename: "unsavedKindFolder",
    folder_delete: "unsavedKindFolder",
    folder_op_dismiss: "unsavedKindFolder",
    rule_create: "unsavedKindRule",
    rule_update: "unsavedKindRule",
    rule_delete: "unsavedKindRule",
  }),
);
const whatOf = (t: Translate, kind: string): string => t(KIND_LABELS.get(kind) ?? "unsavedKindOther");

/** A refusal that says nothing a person can use: no code, the unhandled 500's "internal error", or no words. */
const opaque = (e: { code: string | null; message: string }): boolean =>
  e.code === null || e.code === "internal" || e.message.trim() === "";

/** The answers that mean the account was never reached: no wire, no answer in time, the renewal down. */
const UNREACHED = new Set(["network", "timeout", "offline_read_only"]);

/** Why a queued change has not gone through, from its own last attempt (today's `queuedReason`, word for word). */
function queuedWhy(m: QueuedChange, t: Translate, held: string | undefined): string {
  const e = m.error ?? null;
  if (e === null) return t("unsavedQueuedWaiting");
  if (e.code === "offline_read_only" && held !== undefined) return held;
  if (e.code !== null && UNREACHED.has(e.code)) return t("unsavedQueuedWhy");
  if (e.code === "not_signed_in") return e.message.trim() === "" ? t("unsavedQueuedWhy") : e.message;
  return opaque(e) ? t("unsavedQueuedServerWhy") : e.message;
}

export interface UnsavedListProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** The notice's sentence: what could not be saved, or has not gone through yet. */
  readonly title: string;
  readonly abandoned: readonly AbandonedMutation[];
  readonly queued: readonly QueuedChange[];
  /** Why a change is held while this computer's copy refuses its own pull; none where it does not. */
  readonly held?: string;
  readonly onRetry: (id: string) => Promise<MutationResult>;
  readonly onDiscard: (id: string) => Promise<void>;
  readonly onDiscardMany?: (ids: readonly string[]) => Promise<void>;
  readonly onRetryQueued: (id: string) => Promise<MutationResult | null>;
  /** Withdraws by the verb's key, the engine's handle for a queued verb. */
  readonly onDiscardQueued: (key: string) => Promise<void>;
  /** A confirmed retry of a Send + Done is released through the composer's one door, as every other road's. */
  readonly release?: ((outcome: MutationResult) => void) | null;
}

type ReviewRow = {
  readonly id: string;
  readonly queuedKey?: string;
  readonly what: string;
  readonly kind: AbandonedMutation["mutation"]["kind"];
  readonly draft?: { subject: string; body: string };
  readonly why: string;
  readonly retryable: boolean;
};

/** Recovery sentences shared by the notice, the review rows and their manual retry results. */
const recoveryWords = {
  en: {
    uncertain: "We couldn’t confirm whether this message was sent. Check Sent before sending it again.",
    noTrash: "This mailbox has no Trash folder. Delete the message in your provider’s mail app.",
    thread: "The original conversation could not be found.",
    forward: "The message you wanted to forward could not be found.",
    reply: "The message you wanted to reply to could not be found.",
    draft: "The draft could not be saved. You can copy your text here.",
  },
  de: {
    uncertain:
      "Es ist unklar, ob diese Nachricht gesendet wurde. Prüfe „Gesendet“, bevor du sie erneut sendest.",
    noTrash: "Dieses Postfach hat keinen Papierkorb. Lösche die Nachricht in der Mail-App deines Anbieters.",
    thread: "Die ursprüngliche Unterhaltung wurde nicht gefunden.",
    forward: "Die Nachricht, die du weiterleiten wolltest, wurde nicht gefunden.",
    reply: "Die Nachricht, auf die du antworten wolltest, wurde nicht gefunden.",
    draft: "Der Entwurf konnte nicht gespeichert werden. Du kannst deinen Text hier kopieren.",
  },
};

function useRecoveryReason() {
  const words = recoveryWords[useLocale()];
  return (kind: ReviewRow["kind"], error: AbandonedMutation["error"], refusedCode?: string | null) => {
    const key = recoveryReason(kind, error, refusedCode);
    return key && words[key];
  };
}

function recoveryReason(
  kind: ReviewRow["kind"],
  error: AbandonedMutation["error"],
  refusedCode?: string | null,
) {
  if (
    kind === "mail_send" &&
    (refusedCode === "send_unverified" || error.code === "send_unverified" || error.status === 404)
  ) {
    return "uncertain";
  }
  if (kind === "message_delete" && (error.code === "no_trash_folder" || refusedCode === "no_trash_folder")) {
    return "noTrash";
  }
  if (kind !== "draft_save" || (error.code !== "not_found" && error.status !== 404)) return;
  if (error.message === "thread not found") return "thread";
  if (error.message === "forwarded message not found") return "forward";
  if (error.message === "reply target not found") return "reply";
  return "draft";
}

function groupRows(rows: readonly ReviewRow[]): ReviewRow[][] {
  const groups = new Map<string, ReviewRow[]>();
  for (const row of rows) {
    const key = JSON.stringify([
      row.draft && row.id,
      row.what,
      row.why,
      row.retryable,
      row.queuedKey !== undefined,
    ]);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()];
}

function useReviewActions(props: UnsavedListProps, t: Translate) {
  const recovery = useRecoveryReason();
  const actionLocked = useRef(false);
  const [busy, setBusy] = useState<{ id: string; act: Answer } | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const run = useStableCallback(async (id: string, act: Answer, press: () => Promise<Said | null>) => {
    if (actionLocked.current) return;
    actionLocked.current = true;
    setBusy({ id, act });
    try {
      setSaid(await press());
    } finally {
      actionLocked.current = false;
      setBusy(null);
    }
  });

  const retry = async (row: ReviewRow): Promise<Said | null> => {
    const outcome =
      row.queuedKey === undefined ? await props.onRetry(row.id) : await props.onRetryQueued(row.id);
    if (outcome === null || isMissingOutboxTarget(outcome.error, row.kind)) return null;
    if (row.queuedKey !== undefined && pressVerdict(outcome).kind !== "refused") return null;
    if (row.queuedKey === undefined && outcome.status === "confirmed") {
      if (outcome.andDone !== undefined) props.release?.(outcome);
      if (outcome.firstSend !== undefined) return { id: row.id, message: t("unsavedSendAlreadyWent") };
    }
    return outcome.error
      ? { id: row.id, message: recovery(row.kind, outcome.error) ?? outcome.error.message }
      : null;
  };
  const discard = async (rows: readonly ReviewRow[]): Promise<null> => {
    const abandoned = rows.filter((row) => row.queuedKey === undefined).map((row) => row.id);
    if (abandoned.length > 1 && props.onDiscardMany) await props.onDiscardMany(abandoned);
    else for (const id of abandoned) await props.onDiscard(id);
    for (const row of rows) {
      if (row.queuedKey !== undefined) await props.onDiscardQueued(row.queuedKey);
    }
    return null;
  };
  return { busy, said, setSaid, run, retry, discard };
}

/** The pure half: the rows and their answers in, the kit's dialog out. */
export function UnsavedListOf(props: UnsavedListProps) {
  const t = useText("sync") as Translate;
  const drafts = useText("drafts");
  const write = useText("write");
  const { busy, said, setSaid, run, retry, discard } = useReviewActions(props, t);
  const recovery = useRecoveryReason();
  const sentence = (message: string) => message || t("unsavedNoReason");
  const rows: ReviewRow[] = [
    ...props.abandoned
      .filter((m) => !isMissingOutboxTarget(m.error, m.mutation.kind))
      .map((m) => ({
        id: m.id,
        kind: m.mutation.kind,
        what: whatOf(t, m.mutation.kind),
        draft: m.mutation.kind === "draft_save" ? m.mutation : undefined,
        why: m.superseded
          ? t("unsavedSuperseded")
          : (recovery(m.mutation.kind, m.error, m.refusedCode) ??
            (opaque(m.error)
              ? t(m.error.code === "internal" ? "unsavedServerFault" : "unsavedNoReason")
              : m.error.code === "discard_unsupported"
                ? drafts("discardUnsupported")
                : m.error.code === "schedule_unconfirmed"
                  ? write("status.scheduleUnconfirmed")
                  : m.mutation.kind === "move" && m.error.code === "forbidden"
                    ? t("unsavedMoveForbidden")
                    : m.error.message)),
        retryable: m.retryable,
      })),
    ...props.queued
      .filter((m) => !isMissingOutboxTarget(m.error, m.mutation.kind))
      .map((m) => ({
        id: m.id,
        queuedKey: m.key,
        kind: m.mutation.kind,
        what: whatOf(t, m.mutation.kind),
        why: queuedWhy(m, t, props.held),
        retryable: true,
      })),
  ];
  const rowGone = said !== null && !rows.some((row) => row.id === said.id);
  const discardAll = "discard-all";

  return (
    <Dialog
      open={props.open && (rows.length > 0 || said !== null)}
      onClose={() => {
        setSaid(null);
        props.onClose();
      }}
      title={props.title}
      list
      keysOn="cancel"
      cancel={{ label: t("unsavedHide") }}
      confirm={
        rows.length > 1
          ? {
              label: t("unsavedDiscardAll"),
              onPress: () => void run(discardAll, "discard", () => discard(rows)),
              disabled: busy !== null,
            }
          : undefined
      }
      said={rowGone ? { line: sentence(said.message), refused: true } : undefined}
    >
      {groupRows(rows).map((group) => {
        const first = group[0]!;
        const answer = group.find((row) => row.id === said?.id);
        const why = answer
          ? sentence(said!.message)
          : group.length === 1
            ? first.why
            : t("unsavedGroupReason", { count: group.length, reason: first.why });
        return (
          <Fragment key={first.id}>
            <WaitRow
              about={first.draft?.subject}
              what={first.what}
              why={why}
              refused={first.queuedKey === undefined}
              acts={[
                ...(first.retryable
                  ? [
                      {
                        label: t("unsavedRetry"),
                        onPress: () =>
                          void run(first.id, "retry", async () => {
                            let result: Said | null = null;
                            for (const row of group) result = (await retry(row)) ?? result;
                            return result;
                          }),
                        busy: busy?.id === first.id && busy.act === "retry",
                      },
                    ]
                  : []),
                {
                  label: t("unsavedDiscard"),
                  onPress: () => void run(first.id, "discard", () => discard(group)),
                  busy: busy?.act === "discard" && (busy.id === first.id || busy.id === discardAll),
                },
              ]}
            />
            {first.draft && (
              <textarea aria-label={first.draft.subject || first.what} readOnly value={first.draft.body} />
            )}
          </Fragment>
        );
      })}
    </Dialog>
  );
}

/** What could not be saved, or has not gone through yet, in today's words; null when nothing waits. The `unsaved`
 * notice's sentence and the list's title; its keys are the whole catalogue's (`sync.…`). */
export function unsavedTitle(t: Translate, abandoned: number, queued: number): string | null {
  if (abandoned > 0) return t("sync.unsavedCount", { count: abandoned });
  return queued > 0 ? t("sync.unsavedPendingCount", { count: queued }) : null;
}

const UnsavedContext = createContext<{
  title: string | null;
  line?: string;
  failed: boolean;
  show: () => void;
} | null>(null);

export function useUnsavedChanges() {
  const changes = useContext(UnsavedContext);
  if (changes === null) throw new Error("The pending changes list is not mounted.");
  return changes;
}

/** The list's one mount, over the engine the ground stands over: what stands under it may open it. */
export function UnsavedList({ children }: { readonly children: ReactNode }) {
  const [listed, setListed] = useState(false);
  const show = useStableCallback(() => setListed(true));
  const engine = useEngine();
  // The full recovery list stays intact. Only the ground notice omits refusals already explained.
  const { abandoned, queued, unreported, said } = useUntoldChanges();
  const { mailboxes } = useMailState();
  const tm = useText("mailboxes");
  const sync = useText("sync") as Translate;
  const release = useSendRelease();
  const failed = unreported.length > 0;
  const change = unreported[0] ?? queued[0];
  const recovery = useRecoveryReason();
  const uncertain = abandoned.find(
    (m) => m.mutation.kind === "mail_send" && !said(m) && recovery(m.mutation.kind, m.error, m.refusedCode),
  );
  const refusal =
    uncertain ?? (unreported[0]?.mutation.kind === "message_delete" ? unreported[0] : undefined);
  const warning = refusal && recovery(refusal.mutation.kind, refusal.error, refusal.refusedCode);
  const count = abandoned.length + queued.length;
  const title =
    change === undefined
      ? null
      : (warning ?? sync(failed ? "unsavedOneFailed" : "unsavedOneWaiting", { kind: change.mutation.kind }));
  const others = unreported.length + queued.length - 1;
  const line = others > 0 ? sync("unsavedReviewMore", { count: others }) : undefined;
  const notice = useMemo(() => ({ title, line, failed, show }), [title, line, failed, show]);
  const dialogTitle = warning
    ? sync("unsavedReview")
    : count > 1 && (abandoned.length === 0 || queued.length === 0)
      ? unsavedTitle(
          (key, values) => sync(key.slice("sync.".length), values),
          abandoned.length,
          queued.length,
        )
      : title;
  return (
    <UnsavedContext.Provider value={notice}>
      {children}
      <UnsavedListOf
        open={listed}
        onClose={() => setListed(false)}
        title={dialogTitle ?? ""}
        abandoned={abandoned}
        queued={queued}
        held={copyRefused(mailboxes) ? tm("desktopStateStoreRefused") : undefined}
        onRetry={(id) => engine.retryAbandoned(id)}
        onDiscard={(id) => discardUnsavedChange(engine, id)}
        onDiscardMany={(ids) => engine.discardAbandonedMany(ids)}
        onRetryQueued={(id) => engine.retryQueued(id)}
        onDiscardQueued={(key) => engine.withdrawQueued(key).then(() => undefined)}
        release={release}
      />
    </UnsavedContext.Provider>
  );
}
