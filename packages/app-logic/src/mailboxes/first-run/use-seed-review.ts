/**
 * THE SENT-MAIL REVIEW — "you have written to these people; shall I let them through?" — as the shipped review did it,
 * over the host's `seedReview` wire. The list is shown before it acts: everyone starts ticked but whoever a rule
 * already stands for; a filter narrows the list and the two bulk presses act on what it shows and nothing past it; a
 * refused confirm keeps the review and every tick, says why above the list, and one press tries again. Each press
 * carries a key of its own, so a retry is told from a second press. It writes rules and moves nothing.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { seedReviewOf, type SeedCandidate, type SeedReviewRead } from "./answers.js";
import { boundedCall, CallTimedOut } from "./use-writes.js";
import { displayAddress } from "../../text/idn.js";
import { labelKey } from "../../text/label-key.js";
import { nameSearchKey } from "../../text/name-search-key.js";

export interface SeedConfirmOptions {
  idempotencyKey?: string;
  reviewedAt?: string;
  signal?: AbortSignal;
}

export interface SeedReviewWireLike {
  read(): Promise<unknown>;
  confirm(addresses: string[], opts?: SeedConfirmOptions): Promise<unknown>;
}

export interface SeedReviewInput {
  /**
   * The host's wire, or `null` while the review is not owed: nothing is read, and the review rests at its start (the
   * next wire handed in reads afresh, as a review mounted anew did).
   */
  readonly wire: SeedReviewWireLike | null;
  /** The consent event landed: the caller reads the world again. */
  onDone(): void;
  /** Found nobody to decide about. Given: the review draws nothing and hands back; absent, it says so. */
  readonly onNothingToDecide?: () => void;
  /**
   * The review came back after its answer (`SeedOffer.fresh`): it is about the people not asked about yet and nobody
   * else. Whoever was shown before, decided or left unticked, is not in it, so a press can only send the new people.
   */
  readonly freshOnly?: boolean;
  /**
   * When the account's sent mail was last complete (`historyThroughOf`). A change is sent mail that arrived: the
   * list is read again, so a review offered while a mailbox was still importing shows that mailbox's people too.
   * Whoever the person had unticked stays unticked.
   */
  readonly asOf?: string | null;
}

export type SeedSaid = "errorConnection" | null;

export type SeedPhase =
  | { readonly at: "loading" }
  | { readonly at: "ready"; readonly review: SeedReviewRead; readonly error?: SeedSaid }
  | { readonly at: "confirming"; readonly review: SeedReviewRead }
  /** The first read failed; `asking` while it is made again, on the same page, which can still be left. */
  | { readonly at: "unavailable"; readonly said: SeedSaid; readonly asking?: true };

const newKey = (): string =>
  globalThis.crypto?.randomUUID?.() ?? `seed-${Date.now()}-${Math.random().toString(36).slice(2)}`;

function saidOf(thrown: unknown): SeedSaid {
  return typeof thrown === "object" && thrown !== null && "status" in thrown && thrown.status === 0
    ? "errorConnection"
    : null;
}

export interface SeedReview {
  readonly phase: SeedPhase;
  /** Nobody to decide about: no one written to, or everyone decided already. */
  readonly nothing: boolean;
  readonly filter: string;
  setFilter(next: string): void;
  /** What the filter shows, and of it, who may be ticked. */
  readonly shown: readonly SeedCandidate[];
  readonly actionable: readonly SeedCandidate[];
  readonly shownChecked: number;
  /** The two bulk presses are offered: a question about the whole list, so they do not come and go under a filter. */
  readonly bulkOffered: boolean;
  readonly checked: ReadonlySet<string>;
  toggle(address: string): void;
  setShown(on: boolean): void;
  confirm(): void;
  /** The read that failed is made again. It acts only while the phase is unavailable and nothing is asked. */
  again(): void;
}

const LOADING: SeedPhase = { at: "loading" };

/** The review narrowed to the people not asked about yet; what the robot filter left out was said the first time. */
function freshOf(review: SeedReviewRead): SeedReviewRead {
  return {
    ...review,
    candidates: review.candidates.filter((c) => c.fresh && !c.alreadyDecided),
    excluded: [],
  };
}

function useSeedConfirmation({
  wire,
  phase,
  checked,
  setPhase,
  onDone,
}: {
  wire: SeedReviewWireLike | null;
  phase: SeedPhase;
  checked: ReadonlySet<string>;
  setPhase: Dispatch<SetStateAction<SeedPhase>>;
  onDone(): void;
}): () => void {
  const saving = useRef<AbortController | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(
    () => () => {
      saving.current?.abort();
      saving.current = null;
    },
    [wire],
  );
  return useCallback(() => {
    if (wire === null || phase.at !== "ready" || saving.current !== null) return;
    const { review } = phase;
    const request = new AbortController();
    saving.current = request;
    setPhase({ at: "confirming", review });
    const opts = {
      idempotencyKey: newKey(),
      ...(review.readAt === null ? {} : { reviewedAt: review.readAt }),
    };
    const finish = (error?: SeedSaid): boolean => {
      if (saving.current !== request) return false;
      saving.current = null;
      setPhase((current) =>
        current.at === "confirming" ? { at: "ready", review: current.review, error } : current,
      );
      return true;
    };
    void boundedCall(request.signal, (signal) => wire.confirm([...checked], { ...opts, signal })).then(
      () => {
        if (finish()) done.current();
      },
      (thrown: unknown) => {
        finish(thrown instanceof CallTimedOut ? null : saidOf(thrown));
      },
    );
  }, [wire, phase, checked, setPhase]);
}

export function useSeedReview({
  wire,
  onDone,
  onNothingToDecide,
  freshOnly = false,
  asOf = null,
}: SeedReviewInput): SeedReview {
  const [phase, setPhase] = useState<SeedPhase>(LOADING);
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set());
  const [filter, setFilter] = useState("");
  /* Asking again re-runs this same effect: the counter in its dependencies, never a second copy of the read. */
  const [reads, setReads] = useState(0);
  /* Who the last read of this wire offered: a read made again keeps the ticks the person took off. */
  const offered = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (wire === null) {
      setPhase(LOADING);
      setChecked((s) => (s.size === 0 ? s : new Set()));
      setFilter("");
      offered.current = null;
      return;
    }
    let live = true;
    /* A read made again that fails leaves the list that stands, and what was ticked on it: only a first one says so. */
    const failed = (said: SeedSaid): void => {
      if (offered.current === null) setPhase({ at: "unavailable", said });
    };
    wire.read().then(
      (answer) => {
        if (!live) return;
        const read = seedReviewOf(answer);
        if (read === null) {
          failed(null);
          return;
        }
        const review = freshOnly ? freshOf(read) : read;
        setPhase((current) => ({ at: current.at === "confirming" ? "confirming" : "ready", review }));
        /* EVERYONE STARTS TICKED but whoever is decided already: they are shown, never written again. On a read
           made again, whoever was offered before and unticked stays unticked. */
        const before = offered.current;
        offered.current = new Set(review.candidates.map((c) => c.address));
        setChecked(
          (was) =>
            new Set(
              review.candidates
                .filter((c) => !c.alreadyDecided && !(before?.has(c.address) === true && !was.has(c.address)))
                .map((c) => c.address),
            ),
        );
      },
      (thrown: unknown) => {
        if (live) failed(saidOf(thrown));
      },
    );
    return () => {
      live = false;
    };
  }, [wire, freshOnly, asOf, reads]);
  const again = useCallback(() => {
    if (phase.at !== "unavailable" || phase.asking) return;
    setPhase({ ...phase, asking: true });
    setReads((n) => n + 1);
  }, [phase]);
  const review = phase.at === "ready" || phase.at === "confirming" ? phase.review : null;
  const nothing = phase.at === "ready" && phase.review.candidates.every((c) => c.alreadyDecided);
  const handBack = useRef(onNothingToDecide);
  handBack.current = onNothingToDecide;
  useEffect(() => {
    if (nothing) handBack.current?.();
  }, [nothing]);
  const shown = useMemo(() => {
    if (review === null) return [];
    const q = filter.trim().toLowerCase();
    if (!q) return review.candidates;
    const nq = labelKey(q);
    const nameNq = nameSearchKey(q);
    const includesQuery = (value: string, needle: string, key: (s: string) => string): boolean => {
      const v = value.toLowerCase();
      if (v.includes(q)) return true;
      return needle !== "" && key(v).includes(needle);
    };
    return review.candidates.filter(
      (c) =>
        c.address.includes(q) ||
        includesQuery(c.name ?? "", nameNq, nameSearchKey) ||
        includesQuery(displayAddress(c.address), nq, labelKey),
    );
  }, [review, filter]);
  const actionable = useMemo(() => shown.filter((c) => !c.alreadyDecided), [shown]);
  const confirm = useSeedConfirmation({ wire, phase, checked, setPhase, onDone });
  return {
    phase,
    nothing,
    filter,
    setFilter,
    shown,
    actionable,
    shownChecked: actionable.filter((c) => checked.has(c.address)).length,
    bulkOffered: (review?.candidates.filter((c) => !c.alreadyDecided).length ?? 0) > 1,
    checked,
    toggle: (address) =>
      setChecked((s) => {
        const next = new Set(s);
        if (next.has(address)) next.delete(address);
        else next.add(address);
        return next;
      }),
    setShown: (on) =>
      setChecked((s) => {
        const next = new Set(s);
        for (const c of actionable) {
          if (on) next.add(c.address);
          else next.delete(c.address);
        }
        return next;
      }),
    confirm,
    again,
  };
}

/**
 * The frame's one sent-mail review, read where its offer is worked out and provided once by whoever reads it: the
 * stage draws this one, so the read the stage waited on is never made twice.
 */
export const SeedReviewContext = createContext<SeedReview | null>(null);

/** The frame's sent-mail review, or `null` where nobody provides one. */
export function useSeedReviewHere(): SeedReview | null {
  return useContext(SeedReviewContext);
}
