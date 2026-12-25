import type { ComposeAttachment, EngineDraft } from "@ohmail/wire";
import type { MutationResult, OhmailEngine } from "@ohmail/client-engine";
import type { StorageScope } from "../storage/scope.js";
import {
  keepSwitchCopy,
  parseRecipients,
  signatureOf,
  type ComposeFields,
  type SwitchCopy,
} from "./compose.js";

import { serverFileOf } from "../write/server-file.js";
import { DraftReceipts } from "./draft-receipts.js";

export function afterDraftSwitch(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame !== "function") {
      setTimeout(resolve, 0);
      return;
    }
    const fallback = setTimeout(resolve, 100);
    requestAnimationFrame(() => {
      clearTimeout(fallback);
      setTimeout(resolve, 0);
    });
  });
}

/** Only the files visible at Discard may follow the letter. A later save may change the revision alone. */
export function fileDiscard(
  engine: OhmailEngine,
  id: string | null,
  files: readonly ComposeAttachment[] | undefined,
  base: string | null,
) {
  if (!id) return;
  const row = engine.confirmedDraft?.(id);
  const up = engine.draftFilesUp;
  if (up?.keptNow() !== true && !row?.files?.length) return;
  const undoFileIds: string[] = [];
  for (const file of files ?? []) {
    const mark = serverFileOf(file);
    if (!mark) continue;
    const held = up?.files(mark.slot).find((f) => f.id === mark.id);
    if (!mark.here || held?.pieces != null || row?.files?.some((f) => f.id === mark.id))
      undoFileIds.push(mark.id);
  }
  const revision = base ?? row?.contentRevision;
  let queued: string | undefined;
  let finish!: (deleted: boolean) => void;
  const settled = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  const unchanged = () => {
    const current = engine.confirmedDraft?.(id);
    return (
      !!row &&
      !!revision &&
      current?.status === "draft" &&
      current.contentRevision === revision &&
      current.updatedAt === row.updatedAt &&
      (current.files?.length ?? 0) === undoFileIds.length &&
      (current.files ?? []).every((file) => undoFileIds.includes(file.id))
    );
  };
  return {
    id,
    revision,
    undoFileIds,
    unchanged,
    answer(result: MutationResult) {
      if (result.status === "queued") queued = result.key;
      else finish(result.status === "confirmed");
    },
    async undo(withdrawn?: () => void): Promise<"withdrawn" | "refused" | "deleted"> {
      if (queued && (await engine.withdrawQueued?.(queued).catch(() => "unknown")) === "withdrawn") {
        withdrawn?.();
        // A lost DELETE response can leave a retry queued after sync has confirmed the deletion.
        if (!engine.confirmedDraft?.(id) && engine.store.isTombstoned("draft", id)) return "deleted";
        return unchanged() ? "withdrawn" : "refused";
      }
      return (await settled) ? "deleted" : "refused";
    },
  } as const;
}

export type FileDiscard = ReturnType<typeof fileDiscard>;

interface Update {
  edited: number;
  observed: number;
  ticket: string;
  fields: ComposeFields;
  revision: string | null;
  done: Promise<void>;
  copy?: SwitchCopy;
}

/** A draft can be opened again before its update has even entered the outbox. */
export class DraftUpdates {
  private readonly receipts: DraftReceipts;
  constructor(
    private readonly engine: OhmailEngine,
    scope: StorageScope,
  ) {
    this.receipts = new DraftReceipts(engine, scope);
  }

  // A press can land after the save settles but before the list repaints.
  // Associate the ticket with the actual row that was painted.
  readonly painted = new WeakMap<EngineDraft, string>();
  private readonly latest = new Map<string, Update>();

  private readonly recent = new Map<string, { source: EngineDraft; draft: EngineDraft }>();

  afterSave(id: string, ticket?: string) {
    const receipt = ticket && this.receipts.get(id);
    return receipt && receipt.ticket === ticket ? receipt.draft : undefined;
  }

  latestRow(row: EngineDraft) {
    return this.receipts.latest(row);
  }

  reconcile() {
    this.receipts.reconcile();
  }

  /** A delayed acknowledgement must not move an older edit ahead of
   * a newer one. Unrelated rows retain the selector's last-edit order. */
  editTime(row: EngineDraft) {
    const pending = this.latest.get(row.id);
    if (pending) return pending.edited;
    const receipt = this.receipts.get(row.id);
    return receipt && receipt.draft.contentRevision === row.contentRevision
      ? receipt.edited
      : Date.parse(row.updatedAt);
  }

  private readonly discarding = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private version = 0;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  snapshot = () => this.version;
  hide(id: string, on: boolean) {
    if (this.discarding.has(id) === on) return;
    if (on) this.discarding.add(id);
    else this.discarding.delete(id);
    this.publish();
  }
  private publish() {
    this.version++;
    for (const notify of this.listeners) notify();
  }

  /** Only the second refusal of our own saved version needs the retry
   * message. A conflicting external edit keeps the changed-draft notice. */
  refusedTwice(row: EngineDraft) {
    return row.status === "draft" && !!row.contentRevision && this.receipts.refused(row);
  }

  /** A foreground refusal leaves a marker. A restored outbox operation
   * reports its refusal through the engine. Neither hides a real draft. */
  inReview(row: EngineDraft) {
    return (
      row.status === "draft" &&
      !!row.contentRevision &&
      (this.receipts.refused(row) ||
        !!this.engine
          .abandoned?.()
          .some(
            ({ mutation, error, superseded }) =>
              !superseded &&
              error.code === "draft_changed" &&
              mutation.kind === "draft_discard" &&
              mutation.draftId === row.id &&
              mutation.ifContentRevision === row.contentRevision,
          ))
    );
  }
  hidden(row: EngineDraft, _version: number) {
    return this.discarding.has(row.id);
  }

  /** A conflict is retryable only if this editor can account for the current
   * revision. A later edit by any other writer stays on the account. */
  async discard(
    id: string,
    initial: { ifContentRevision?: string; ifUpdatedAt?: string; undoFileIds?: readonly string[] },
    issue: (version: typeof initial, onSettled: (result: MutationResult) => void) => Promise<MutationResult>,
    allowed: () => boolean,
    onSettled: (result: MutationResult) => void,
    saveTicket?: string,
    guard?: FileDiscard,
  ) {
    const attempt = async (version: typeof initial, retry: boolean): Promise<MutationResult> => {
      let queued = false;
      const settle = async (result: MutationResult): Promise<MutationResult> => {
        if (result.status === "confirmed") this.forget(id);
        if (result.error?.code !== "draft_changed" || !version.ifContentRevision) return result;
        await this.engine.syncOnce().catch(() => undefined);
        const row = this.engine.confirmedDraft?.(id);
        const mine = this.receipts.get(id);
        if (
          !row ||
          row.status !== "draft" ||
          !mine ||
          !row.contentRevision ||
          mine.draft.contentRevision !== row.contentRevision ||
          (version.ifContentRevision !== row.contentRevision && mine.ticket !== saveTicket) ||
          !allowed()
        )
          return result;
        if (!retry) {
          this.receipts.markRefused(id, row.contentRevision);
          this.publish();
          return result;
        }
        const answer = await attempt(
          { ifContentRevision: row.contentRevision, ifUpdatedAt: row.updatedAt },
          false,
        );
        // The retry supersedes only this attempt's refusal.
        await this.engine.discardAbandoned?.(result.id).catch(() => undefined);
        return answer;
      };
      const guarded = guard ? { ...version, undoFileIds: guard.undoFileIds } : version;
      const result = await issue(guarded, (receipt) => {
        if (queued)
          void settle(receipt)
            .then((answer) => {
              if (answer.status !== "queued") onSettled(answer);
            })
            .catch(() => onSettled(receipt));
      });
      queued = result.status === "queued";
      return settle(result);
    };
    return attempt(initial, true);
  }

  forget(id: string) {
    this.receipts.forget(id);
    this.recent.delete(id);
  }

  /** Reuse a fetched body only for the exact row that requested it. */
  remember(source: EngineDraft, draft: EngineDraft) {
    if (!source.contentRevision) return;
    this.recent.delete(source.id);
    this.recent.set(source.id, { source, draft });
    if (this.recent.size > 8) this.recent.delete(this.recent.keys().next().value!);
  }

  visible(row: EngineDraft, active?: ComposeFields) {
    if (row.status !== "draft") return row;
    const pending = this.latest.get(row.id);
    const fields = active ?? pending?.fields;
    if (fields) {
      const visible = {
        ...draftWithFields(row, fields),
        contentRevision: pending?.revision ?? row.contentRevision,
      };
      if (pending && fields === pending.fields) this.painted.set(visible, pending.ticket);
      return visible;
    }
    const saved = this.latestRow(row);
    if (saved !== row) return saved;
    const cached = this.recent.get(row.id);
    return cached &&
      cached.source.contentRevision === row.contentRevision &&
      cached.source.updatedAt === row.updatedAt
      ? cached.draft
      : row;
  }

  get(id: string) {
    return this.latest.get(id);
  }

  /** The editor may give up its slot only after keeping this exact version on disk. */
  keep(scope: StorageScope, id: string, fields: ComposeFields, revision: string | null) {
    const copy = keepSwitchCopy(scope, id, fields, revision);
    if (!copy) return false;
    const previous = this.latest.get(id);
    if (
      previous &&
      (previous.fields === fields ||
        (previous.fields.fromMailboxId === fields.fromMailboxId &&
          signatureOf(previous.fields) === signatureOf(fields)))
    ) {
      previous.copy = copy;
      return true;
    }
    return copy;
  }

  /** Only advance along this editor's own receipts. A different writer still gets a conflict. */
  begin(
    id: string,
    fields: ComposeFields,
    revision: string | null,
    mirrored: EngineDraft | null | undefined,
    copy?: SwitchCopy,
  ) {
    const previous = this.latest.get(id);
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const receipt = this.receipts.get(id);
    if (
      receipt &&
      revision &&
      receipt.before.includes(revision) &&
      mirrored &&
      this.latestRow(mirrored) === receipt.draft
    )
      revision = receipt.draft.contentRevision ?? revision;
    const entry: Update = {
      edited: Date.now(),
      observed: this.receipts.observed(id),
      ticket: crypto.randomUUID(),
      fields,
      revision,
      done,
      copy: copy ?? previous?.copy,
    };
    this.latest.set(id, entry);
    // A queued save may settle long after mutate returned. Keep the copy until then.
    let queued = false;
    return {
      wait: previous?.done.then(() => {
        entry.revision = previous.revision;
      }),
      entry,
      end: (result: MutationResult | undefined, refused: (copy: SwitchCopy) => void) => {
        let durable = true;
        if (result?.status === "confirmed" && result.revision && mirrored) {
          durable = this.receipts.acknowledge(
            draftWithFields(mirrored, entry.fields),
            entry,
            result.revision,
            result.seq,
          );
          entry.revision = result.revision;
        }
        finish();
        if (this.latest.get(id) !== entry) return;
        if (result?.status === "queued") {
          queued = true;
          return;
        }
        this.latest.delete(id);
        this.publish();
        if (!entry.copy) return;
        if (result?.status === "confirmed") {
          if (mirrored && !result.revision)
            this.remember(mirrored, {
              ...draftWithFields(mirrored, fields),
              contentRevision: entry.revision ?? mirrored.contentRevision,
            });
          if (durable) entry.copy.remove();
        } else {
          entry.copy.release();
          refused(entry.copy);
        }
      },
      get queued() {
        return queued;
      },
    };
  }
}

/** The same envelope and body are visible in the list and the composer. */
function draftWithFields(row: EngineDraft, fields: ComposeFields): EngineDraft {
  return {
    ...row,
    subject: fields.subject,
    body: fields.body,
    html: fields.html || null,
    to: parseRecipients(fields.to).addresses,
    cc: parseRecipients(fields.cc).addresses,
    bcc: parseRecipients(fields.bcc).addresses,
  };
}
