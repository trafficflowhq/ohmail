/**
 * ASKING YOUR OWN MODEL ABOUT THE SENDERS WAITING AT THE SCREENER. The hosted control is built
 * around a price; here there is nothing metered — the model is one its user set up — so this
 * control shares everything that is not about money (endpoint, request shape, overlay) and
 * drops the dry run and the price. It KEEPS the ladder: dropping the COUNT with the price left
 * one fixed fifty and no way to ask for three hundred but six presses; the rungs are the
 * hosted ladder's own, over the queue, topping out at ALL of them. Without a model nothing is
 * drawn; a model not answering is said in the engine's own sentence; a model that works asks —
 * never a pressable button with nothing behind it. The asking is `local-suggest-run.ts`.
 */

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { AskWell, Button, SizeLadder } from "@ohmail/ui";

import { aiRefusalKey } from "@ohmail/app-logic/screener/ai-refusal-copy";
import type { LocalAiStatus } from "./local-ai.js";
import {
  hydrateSuggestions,
  runSuggest,
  localBatchSizes,
  lanesFor,
  DEFAULT_PER_PRESS,
  type SuggestionRow,
} from "./local-suggest-run.js";

export interface LocalSuggestProps {
  /** Waiting senders with no suggestion yet, in queue order. */
  senders: string[];
  /** Put answers into the one overlay the rows read their chips from. */
  absorb: (rows: SuggestionRow[]) => void;
  /** A caller that provides no live consent answer cannot ask the configured model. */
  permission?: { known: boolean; grant: () => number | null };
  /** What the engine says about this install's model. `null` before the first read has landed. */
  ai: LocalAiStatus | null;
  /** Take the person to the pane where a model is set up. */
  onConfigure: () => void;
}

export function LocalSuggest({ senders, absorb, ai, onConfigure, permission }: LocalSuggestProps) {
  /* See `DesktopScreeningWords` for why `desktopScreener` has to be on `vite.config.ts`'s
     namespace list. Refusal codes select catalogue messages. */
  const t = useTranslations("desktopScreener");
  const shared = useTranslations("screener.suggest");
  const refusal = useTranslations("aiRefusal");
  const provider = useTranslations("aiProvider");
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /**
   * THE RUNG THE PERSON CHOSE, or `null` while they have not — in which case the resting default
   * stands. Kept as the NUMBER rather than an index into the ladder, because the ladder is derived
   * from a queue that shrinks as answers land: an index would silently point at a different size
   * after every chunk, which is the control changing what a press means while somebody reads it.
   */
  const [size, setSize] = useState<number | null>(null);
  /**
   * `run` counts presses and NOTHING ELSE increments it. It is captured when a run starts and
   * compared on every chunk's arrival, so a stop mid-run discards what is still in flight
   * instead of painting it. `busy` latches the press before the
   * first await — set after it, two presses that race both read false and both run.
   */
  const io = useRef({ run: 0, busy: false });

  useEffect(() => {
    let current = true;
    const requests = io.current;
    void hydrateSuggestions().then((rows) => {
      if (current && rows.length > 0) absorb(rows);
    }).catch(() => undefined);
    return () => {
      current = false;
      requests.run++;
    };
  }, [absorb]);

  if (senders.length === 0) return null;

  if (ai === null) {
    /* The first read has not landed. One quiet line rather than a guess in either direction: a
       control that renders "no model" for a moment on every visit teaches people to ignore it. */
    return <span className="scn-sg-note" role="status">{t("suggestChecking")}</span>;
  }

  const unavailable = ai.unavailableReason;
  let problem: string | null = null;
  /* No model set up: the Screener offers nothing and says nothing. Settings is where one is set up. */
  if (ai.provider === null || unavailable === "not_configured") return null;
  if (!ai.available) {
    if (unavailable === "key_absent") problem = provider("verdictNoKey");
    else if (unavailable === "key_unreadable") problem = t("suggestUnreadableKey");
    else if (unavailable === "unverified") problem = provider("verdictUntested");
    else problem = refusal("aiUnavailable");
  }

  if (problem) {
    /* The well in its refused state: the engine's sentence where the question would be, and the
       one verb that answers it. */
    return (
      <AskWell
        state="refused"
        ariaLabel={t("suggestAria")}
        label={problem}
        actions={<Button variant="ghost" onClick={onConfigure}>{t("suggestSetUp")}</Button>}
      />
    );
  }

  /* THE RUNGS, over what is actually waiting — so the top one is "all 312" and not a number
     larger than the queue. `localBatchSizes` is the hosted control's own ladder function. */
  const sizes = localBatchSizes(senders.length);
  /* The chosen rung, or the resting default — and never larger than the queue, which is what
     makes the button's number true when the queue has shrunk under a stale choice. */
  const total = Math.min(senders.length, size ?? DEFAULT_PER_PRESS);
  /* Where the model runs decides how many requests may be in flight. See `lanesFor`: measured
     to be worth nothing against a daemon on this machine, and worth a great deal against a key. */
  const lanes = lanesFor(ai.contentGoesTo);

  const stop = (): void => {
    io.current.run++;
    io.current.busy = false;
    setRunning(false);
    setNotice(null);
  };

  const start = (): void => {
    if (io.current.busy || !permission?.known) return;
    const grant = permission.grant();
    if (grant === null) return;
    // LATCHED BEFORE THE AWAIT. See the ref's comment.
    io.current.busy = true;
    const run = ++io.current.run;
    const mine = (): boolean => io.current.run === run;
    setRunning(true);
    setNotice(shared("progress", { done: 0, total }));
    void (async () => {
      try {
        const out = await runSuggest({
          senders,
          limit: total,
          lanes,
          absorb,
          alive: () => mine() && permission.grant() === grant,
          onProgress: (done, total) => {
            if (mine()) setNotice(shared("progress", { done, total }));
          },
        });
        if (out.abandoned || !mine()) return;
        if (out.refusal) {
          const key = aiRefusalKey(out.refusal);
          const reason = out.refusal.noModel ? t("suggestSetupAfterRefusal", { reason: out.refusal.message }) : key ? refusal(key) : shared("failed");
          setNotice(out.done > 0 ? t("suggestStoppedEarly", { done: out.done, total: out.total, reason }) : reason);
          return;
        }
        setNotice(out.done === 0 ? t("suggestEmpty") : null);
      } catch {
        if (!mine()) return;
        setNotice(shared("failed"));
      } finally {
        if (mine()) {
          io.current.busy = false;
          setRunning(false);
        }
      }
    })();
  };

  /* THE SAME WELL the hosted control uses, so a person who has seen one has seen the other:
     the question and its rungs, the status line, the verbs, the sentence at the foot. `working`
     while a run is on — the confirm carries it along its foot and reads "Suggesting…"; the
     status line carries the count. */
  return (
    <AskWell
      state={running ? "working" : "idle"}
      ariaLabel={t("suggestAria")}
      label={t("suggestAsk", { count: total })}
      /* THE RUNGS. Rendered only when there is a choice to make — one rung is not a ladder,
         it is the button's own number said twice. The top rung says "all N" rather than the
         bare figure, because "all of them" is the thing a person with a backlog is looking
         for and a number alone does not say whether it is all of them. */
      ladder={
        sizes.length > 1 ? (
          <SizeLadder
            sizes={sizes}
            value={total}
            disabled={running || !permission?.known}
            onChange={setSize}
            labelOf={(n) => (n === senders.length ? t("suggestAll", { count: n }) : n)}
          />
        ) : null
      }
      status={running ? notice : null}
      actions={
        running ? (
          <>
            <Button disabled aria-busy="true" data-run="working">{t("suggestRunning")}</Button>
            {/* STOPS THE RUN, and says no more than that. The request already in flight finishes at
                the engine whatever this does — the transport carries no cancellation — so what this
                actually stops is everything after it. */}
            <Button variant="ghost" onClick={stop}>{t("suggestStop")}</Button>
          </>
        ) : (
          <Button disabled={!permission?.known} onClick={start}>{t("suggestGo", { count: total })}</Button>
        )
      }
      note={
        running
          ? null
          : notice ?? t("suggestNote")
      }
    />
  );
}
