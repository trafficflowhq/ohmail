import type { EngineDraft } from "@ohmail/wire";
import type { OhmailEngine } from "@ohmail/client-engine";
import type { StorageScope } from "../storage/scope.js";
import { draftEchoIds, draftEchoSlot } from "./compose.js";

interface Receipt {
  ticket: string;
  edited: number;
  draft: EngineDraft;
  before: string[];
  earliest: number;
}

const limit = 64;
const lifetime = 7 * 86400000;
type Kind = "echo" | "review";

/** Only confirmed saves with an incomplete mirror need a temporary copy.
 * The separate recovery buffer for unconfirmed typing is never evicted here. */
export class DraftReceipts {
  private readonly receipts = new Map<string, Receipt>();
  private readonly reviews = new Map<string, { revision: string; edited: number }>();
  private loaded = false;
  constructor(
    private readonly engine: OhmailEngine,
    private readonly scope: StorageScope,
  ) {}

  private load() {
    if (this.loaded) return;
    this.loaded = true;
    for (const kind of ["echo", "review"] as const) {
      for (const id of draftEchoIds(this.scope, kind)) {
        const slot = draftEchoSlot(this.scope, id, kind);
        const raw = slot.read();
        if (!raw) continue;
        try {
          const item = JSON.parse(raw);
          if (Number.isFinite(item.edited) && item.edited > Date.now() - lifetime) {
            if (kind === "review" && typeof item.revision === "string") {
              this.reviews.set(id, item);
              continue;
            }
            if (
              kind === "echo" &&
              item.draft?.id === id &&
              item.draft.contentRevision &&
              Number.isFinite(item.earliest) &&
              Array.isArray(item.before)
            ) {
              this.receipts.set(id, item);
              continue;
            }
          }
        } catch {
          // An incomplete record cannot establish a revision.
        }
        slot.remove(raw);
      }
      this.trim(kind);
    }
  }

  private trim(kind: Kind, keep?: string) {
    const ids = draftEchoIds(this.scope, kind);
    if (ids.length <= limit) return;
    const others = ids
      .filter((id) => id !== keep)
      .map((id) => {
        const raw = draftEchoSlot(this.scope, id, kind).read();
        let edited = 0;
        try {
          if (raw) edited = JSON.parse(raw).edited ?? 0;
        } catch {
          /* expired */
        }
        return { id, raw, edited };
      })
      .sort((a, b) => a.edited - b.edited);
    for (const { id, raw } of others.slice(0, ids.length - limit)) {
      if (raw) draftEchoSlot(this.scope, id, kind).remove(raw);
      if (kind === "echo") this.receipts.delete(id);
      else this.reviews.delete(id);
    }
  }

  get(id: string) {
    this.load();
    return this.receipts.get(id);
  }

  observed(id: string) {
    const cursor = Number(this.engine.store?.getCursor?.());
    return Math.max(
      Number.isSafeInteger(cursor) ? cursor : 0,
      this.engine.store?.record?.("draft", id)?.seq ?? 0,
    );
  }

  acknowledge(
    draft: EngineDraft,
    entry: { ticket: string; revision: string | null; edited: number; observed: number },
    revision: string,
    seq: number | null,
  ) {
    const id = draft.id;
    const prior = this.get(id);
    const previous = prior && prior.draft.contentRevision === entry.revision ? prior : undefined;
    const confirmed = this.engine.confirmedDraft?.(id);
    const landed = confirmed?.contentRevision === revision;
    const before = [...(previous?.before ?? []), ...(entry.revision ? [entry.revision] : [])];
    // A changed save must come after the mirror seen before submission and
    // after the preceding save of this draft, even without a sequence header.
    const earliest = seq || Math.max(entry.observed, previous?.earliest ?? 0) + 1;
    const record: Receipt = {
      edited: entry.edited,
      ticket: entry.ticket,
      earliest,
      before: landed ? [] : [...new Set(before)].filter((r) => r !== revision).slice(-32),
      draft: landed ? confirmed : { ...draft, contentRevision: revision },
    };
    this.receipts.delete(id);
    this.receipts.set(id, record);
    const slot = draftEchoSlot(this.scope, id);
    let durable = true;
    if (!landed) {
      durable = slot.save(JSON.stringify(record));
      this.trim("echo", id);
    } else if (previous) slot.remove(JSON.stringify(previous));
    if (this.receipts.size > limit) this.receipts.delete(this.receipts.keys().next().value!);
    return durable;
  }

  latest(row: EngineDraft) {
    if (row.status !== "draft" || !row.contentRevision) return row;
    const receipt = this.get(row.id);
    if (!receipt?.before.includes(row.contentRevision)) return row;
    const seq = this.engine.store?.record?.("draft", row.id)?.seq;
    // A digest can recur when another writer restores earlier text.
    // Only cover a demonstrably older mirror, never a later occurrence.
    const stale = seq ? seq < receipt.earliest : !!row.updatedAt && row.updatedAt === receipt.draft.updatedAt;
    return stale ? receipt.draft : row;
  }

  reconcile() {
    this.load();
    for (const id of new Set([...this.receipts.keys(), ...this.reviews.keys()])) {
      const current = this.engine.confirmedDraft?.(id);
      if (current?.status === "sent" || this.engine.store?.isTombstoned?.("draft", id)) {
        this.forget(id);
        continue;
      }
      const cutoff = Date.now() - lifetime;
      const review = this.reviews.get(id);
      if (review && (review.edited <= cutoff || (current && current.contentRevision !== review.revision)))
        this.clearReview(id);
      const receipt = this.receipts.get(id);
      if (!receipt) continue;
      if (receipt.edited <= cutoff) {
        draftEchoSlot(this.scope, id).remove(JSON.stringify(receipt));
        this.receipts.delete(id);
        continue;
      }
      if (!current || this.latest(current) !== current) continue;
      if (receipt.before.length) draftEchoSlot(this.scope, id).remove(JSON.stringify(receipt));
      if (current.contentRevision !== receipt.draft.contentRevision) this.receipts.delete(id);
      else {
        receipt.before = [];
        receipt.draft = current;
      }
    }
  }

  markRefused(id: string, revision: string) {
    const review = { revision, edited: Date.now() };
    this.reviews.set(id, review);
    draftEchoSlot(this.scope, id, "review").save(JSON.stringify(review));
    this.trim("review", id);
  }

  refused(row: EngineDraft) {
    this.load();
    return this.reviews.get(row.id)?.revision === row.contentRevision;
  }

  private clearReview(id: string) {
    this.reviews.delete(id);
    const slot = draftEchoSlot(this.scope, id, "review");
    const raw = slot.read();
    if (raw) slot.remove(raw);
  }

  forget(id: string) {
    this.receipts.delete(id);
    this.clearReview(id);
    const slot = draftEchoSlot(this.scope, id);
    const raw = slot.read();
    if (raw) slot.remove(raw);
  }
}
