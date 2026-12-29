/**
 * A LIST UNDER A FINGER: wrapped around what stands inside the list's scroller, it listens there for a row's swipe
 * and, at the top of a phone layout, for a pull. The paper moves over a waiting mark while the scroller keeps
 * its layout. The end of the run clears the glass's inset on touch devices.
 */
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { usePull } from "@ohmail/app-logic/session/pull-new-mail";
import { PULL_FIRE, PULL_HOLD, PULL_HOLD_CAP_MS } from "@ohmail/app-logic/touch";
import { pullMark } from "@ohmail/tokens";
import { Button } from "@ohmail/ui/base";
import { PullMark } from "@ohmail/ui/mail";
import { FrameContext } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useText } from "../text/index.js";
import type { ListTouchProps } from "./contract.js";
import { createListTouch, type ListLive, type ListTouchStore } from "./list-touch.js";
import { ListTouchContext } from "./use-row-swipe.js";
import "./touch.css";

/**
 * Whether the spinner holds: from a release that pulled while that pull runs, at most {@link PULL_HOLD_CAP_MS}. Read
 * in the render itself, so the room never closes for a frame between the release and the hold. A release seen while
 * no pull runs is over at once, so a pull started later by the rail or `p` holds no room it did not ask for; a count
 * left from before a remount is over too.
 */
function useHold(asked: number, busy: boolean): { held: boolean; fingered: boolean } {
  const [over, setOver] = useState(asked);
  /* The release this pull answers, past the cap too: the finger's pull is said by its mark, never by a second line. */
  const [answered, setAnswered] = useState(asked);
  useEffect(() => {
    if (busy) return;
    setOver(asked);
    setAnswered(asked);
  }, [busy, asked]);
  useEffect(() => {
    if (asked <= over) return;
    const cap = setTimeout(() => setOver(asked), PULL_HOLD_CAP_MS);
    return () => clearTimeout(cap);
  }, [asked, over]);
  return { held: asked > over && busy, fingered: asked > answered && busy };
}

function PullBeats({ center }: { center: number }) {
  const style = {
    "--pull-rest-opacity": pullMark.restOpacity,
    "--pull-rest-scale": pullMark.restScale,
    transform: `translate(-50%, calc(${center}px - 50%))`,
  } as CSSProperties;
  return (
    <span className="tc-pull-beats" data-pull-mark="" style={style}>
      {pullMark.beats.map((beat) => (
        <i key={beat} className="tc-pull-beat" style={{ "--pull-beat": beat } as CSSProperties} />
      ))}
    </span>
  );
}

/** Fold a held room into the scroll position as its transform closes, so the rows stay where they stand. */
function absorbHold(el: HTMLElement | null) {
  if (!el?.isConnected || el.scrollTop <= 0) return;
  el.scrollTop = Math.max(0, el.scrollTop - PULL_HOLD);
}

/**
 * The room a pull opens at the list's top, with the kit's waiting mark in it: under the finger the mark grows to the
 * point where letting go pulls; let go there, the room holds and the mark runs until the pull is over. A list scrolled
 * on during the hold keeps its rows where they stand when the room closes.
 */
function PullRoom({
  store,
  held,
  scroller,
}: {
  store: ListTouchStore;
  held: boolean;
  scroller: ListTouchProps["scroller"];
}) {
  const distance = useSyncExternalStore(store.subscribe, store.pullOf, store.pullOf);
  const finger = distance !== null;
  const down = distance ?? 0;
  const wasHeld = useRef(held);
  const offset = Math.max(down, held ? PULL_HOLD : 0);
  /* If a person scrolled on during the wait, absorb the offset in the scroll position as the transform closes. */
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const snap = wasHeld.current && !held && el.scrollTop > 0;
    el.style.setProperty("--pull-offset", offset === 0 ? "none" : `0 ${offset}px`);
    el.toggleAttribute("data-pull-direct", finger || snap);
    if (snap) absorbHold(el);
    wasHeld.current = held;
  }, [finger, offset, held, scroller]);
  useEffect(() => {
    const el = scroller.current;
    return () => {
      /* The room's element leaves while a hold is open (the shape changes): fold its offset in, as closing does. */
      if (wasHeld.current) absorbHold(el);
      wasHeld.current = false;
      el?.style.removeProperty("--pull-offset");
      el?.removeAttribute("data-pull-direct");
    };
  }, [scroller]);
  return (
    <div className="tc-pull" aria-hidden="true" data-held={held ? "" : undefined}>
      {held ? (
        <PullBeats center={offset / 2} />
      ) : down > 0 ? (
        <div className="tc-pull-drag">
          <PullMark pulled={down} armed={down >= PULL_FIRE} fullAt={PULL_FIRE} />
        </div>
      ) : null}
    </div>
  );
}

export function ListTouch({
  scroller,
  off = false,
  rowSwipe = true,
  pull,
  run = true,
  children,
}: ListTouchProps) {
  const frame = useContext(FrameContext)?.api;
  const ground = usePull();
  const touch = frame?.plan.pointer === "coarse";
  const compact = frame?.plan.columns === 1;
  const t = useText("sync");
  const [store] = useState(createListTouch);
  const live = useRef<ListLive>({ off, pull });
  live.current = { off, pull };
  const pulls = pull !== NONE;
  const touchPull = touch && frame?.plan.device === "phone" && pulls;
  const touchRows = touch && Boolean(rowSwipe);
  /* One list hears its pull on touch and on a narrow layout: the status lives with both. */
  const listFeedback = (touch || compact) && pulls;
  const mailbox = pull === NONE ? undefined : pull.result?.mailboxId;
  const asked = useSyncExternalStore(store.subscribe, store.askedOf, store.askedOf);
  const { held, fingered } = useHold(asked, touchPull && pull.busy);
  // A finger's pull says it runs with the mark alone; once the mark is gone the list stays quiet until the check ends.
  const quietFeedback = touchPull && (fingered || pull.result?.key === "pullCurrent");
  const feedback =
    pull !== NONE && (pull.busy || pull.result)
      ? t(pull.busy ? "pulling" : (pull.result?.key ?? "pull"))
      : null;
  /* The arrival count is a sibling of the result: it is spoken by the hidden status, not by the visible notice. */
  const arrived = ground !== null && pull !== NONE && pull.run === ground.pull ? (ground.arrived ?? 0) : 0;
  useEffect(() => {
    const el = scroller.current;
    if ((!touchRows && !touchPull) || !el) return;
    return store.attach(el, () => live.current, {
      swipe: touchRows,
      pull: touchPull,
      headings: rowSwipe === "headings",
    });
  }, [touchRows, scroller, store, touchPull, rowSwipe]);
  /* One shape in both cases, so a change of pointer never mounts the list's content again. */
  return (
    <ListTouchContext.Provider value={touchRows ? store : null}>
      {touchPull ? <PullRoom store={store} held={held} scroller={scroller} /> : null}
      {listFeedback ? (
        <span className="oh-vh" role="status">
          {feedback ?? (arrived ? t("pullArrived", { count: arrived }) : null)}
        </span>
      ) : null}
      {listFeedback && feedback !== null && !quietFeedback ? (
        <div className="tc-pull-notice">
          <Button
            wrap
            kind="quiet"
            size="s"
            icon="pull"
            disabled={pull.busy}
            onPress={() => {
              if (mailbox) frame?.commands.go({ place: "settings", sub: "mailboxes", words: { mailbox } });
              else pull.run();
            }}
          >
            {feedback}
          </Button>
        </div>
      ) : null}
      {children}
      {touch && run ? <div className="tc-run" aria-hidden="true" /> : null}
    </ListTouchContext.Provider>
  );
}
