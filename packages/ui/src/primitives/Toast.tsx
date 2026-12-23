/**
 * Toast with the true-undo pattern: the toast carries the action, the
 * action fires exactly once, and firing it dismisses the toast.
 */
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ToastContext, type ToastFn } from "./toast-context.js";
import "./toast.css";

export { ToastContext, useOptionalToast, useToast } from "./toast-context.js";
export type { ToastFn, ToastOptions } from "./toast-context.js";

interface ActiveToast {
  message: string;
  action?: string;
  actionKey?: string;
  onAction?: () => void;
  signal?: AbortSignal;
  yields?: boolean;
  dismiss?: string;
  untilSignal?: boolean;
  key: number;
}

export interface ToastHostProps {
  children?: ReactNode;
}

/** The capsule's fade in `toast.css`; a finished Undo capsule leaves the tree after it. */
const FADE_MS = 300;
/** The gap between the Undo capsule and a notice standing beneath it. */
const STACK_GAP = 8;
/** A one-line capsule plus the gap, for a notice the layout has not measured (jsdom). */
const LIFT_FALLBACK = 44;

type Timer = ReturnType<typeof setTimeout>;

/**
 * Mount once near the app root; children get `useToast()`. TWO SLOTS in one corner: a toast
 * carrying `action` holds the Undo slot for its whole duration, and a notice arriving meanwhile
 * shows beneath it on its own timer instead of replacing it. A notice replaces a notice and an
 * action an action, except that a `yields` notice waits behind one the person's act raised. A
 * notice's arrival lifts the Undo capsule clear of it, once and never while it is pressed. Both
 * slots are polite live regions, mounted at rest so neither is lost, each named by the sentence
 * it holds so the accessibility tree shows what it says.
 */
export function ToastHost({ children }: ToastHostProps) {
  const [held, setHeld] = useState<ActiveToast | null>(null);
  const [heldOn, setHeldOn] = useState(false);
  const [lift, setLift] = useState(0);
  const [notice, setNotice] = useState<ActiveToast | null>(null);
  const [noticeOn, setNoticeOn] = useState(false);
  const heldTimer = useRef<Timer | null>(null);
  const noticeTimer = useRef<Timer | null>(null);
  const live = useRef<ActiveToast | null>(null);
  const noticeEl = useRef<HTMLDivElement>(null);
  /* What the timers and handlers read between renders: which capsule is on, whether the Undo
     capsule is being pressed, and a lift that waits for that press to end. */
  const at = useRef({
    heldOn: false,
    noticeOn: false,
    noticeYields: false,
    noticeKey: 0,
    arrived: false,
    pressing: false,
    pending: 0,
    noticeLift: 0,
  });
  const seq = useRef(0);
  /* The one `yields` notice waiting for the notice slot; a newer one replaces it. */
  const waiting = useRef<{ toast: ActiveToast; duration: number } | null>(null);
  const ids = useId();

  const release = useCallback(() => {
    if (heldTimer.current) clearTimeout(heldTimer.current);
    heldTimer.current = null;
    live.current = null;
    Object.assign(at.current, { heldOn: false, pressing: false, pending: 0 });
    setHeldOn(false);
    setHeld(null);
    setLift(0);
  }, []);

  // Draws into the notice slot on its own timer; when that window ends, a waiting notice follows the fade.
  const drawNotice = useCallback((next: ActiveToast, duration: number) => {
    const s = at.current;
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    if (next.yields) waiting.current = null;
    Object.assign(s, {
      noticeOn: true,
      noticeYields: next.yields === true,
      noticeKey: next.key,
      arrived: true,
    });
    setNotice(next);
    setNoticeOn(true);
    noticeTimer.current = next.dismiss || next.untilSignal ? null : setTimeout(endNotice, duration);
  }, []);

  // The notice's window ends (its timer, or its dismiss button).
  const endNotice = useCallback(() => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    at.current.noticeOn = false;
    setNoticeOn(false);
    const w = waiting.current;
    // After the fade a waiting notice draws; otherwise the sentence leaves the live region.
    noticeTimer.current = setTimeout(() => (w ? drawNotice(w.toast, w.duration) : setNotice(null)), FADE_MS);
  }, [drawNotice]);

  const show = useCallback<ToastFn>(
    (message, options) => {
      if (options?.updateAction) {
        const current = live.current;
        const { signal, action } = options;
        if (!at.current.heldOn || !signal || signal.aborted || current?.signal !== signal || !action) return;
        const updated = { ...current, message, action };
        live.current = updated;
        setHeld(updated);
        return;
      }
      const next: ActiveToast = {
        message: options?.line ? `${message}. ${options.line}` : message,
        action: options?.action,
        actionKey: options?.actionKey,
        onAction: options?.onAction,
        signal: options?.signal,
        yields: options?.yields,
        dismiss: options?.dismiss,
        untilSignal: options?.untilSignal,
        key: ++seq.current,
      };
      const duration = options?.duration ?? 2600;
      const s = at.current;
      if (next.action) {
        if (heldTimer.current) clearTimeout(heldTimer.current);
        live.current = next;
        options?.signal?.addEventListener(
          "abort",
          () => {
            if (live.current?.key === next.key) release();
          },
          { once: true },
        );
        Object.assign(s, { heldOn: true, pressing: false, pending: 0 });
        setHeld(next);
        setHeldOn(true);
        // PLACED above a notice already standing, never moved into place.
        setLift(s.noticeOn ? s.noticeLift || LIFT_FALLBACK : 0);
        heldTimer.current = options?.actionUntilPressed
          ? null
          : setTimeout(() => {
              s.heldOn = false;
              setHeldOn(false);
              // Faded, then gone: the Undo button leaves the tree with its capsule.
              heldTimer.current = setTimeout(release, FADE_MS);
            }, duration);
        return;
      }
      if (next.yields && s.noticeOn && !s.noticeYields) {
        waiting.current = { toast: next, duration };
        return;
      }
      drawNotice(next, duration);
      if (next.untilSignal) {
        next.signal?.addEventListener("abort", () => s.noticeOn && s.noticeKey === next.key && endNotice(), {
          once: true,
        });
      }
    },
    [release, drawNotice, endNotice],
  );

  // The notice's height is known once it is in the tree; its ARRIVAL lifts a standing Undo capsule.
  useEffect(() => {
    const s = at.current;
    const h = noticeEl.current?.offsetHeight ?? 0;
    s.noticeLift = h > 0 ? h + STACK_GAP : LIFT_FALLBACK;
    if (!s.arrived) return;
    s.arrived = false;
    if (!s.heldOn) return;
    if (s.pressing) s.pending = Math.max(s.pending, s.noticeLift);
    else setLift((was) => Math.max(was, s.noticeLift));
  }, [notice]);

  useEffect(
    () => () => {
      if (heldTimer.current) clearTimeout(heldTimer.current);
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    },
    [],
  );

  const fireAction = useCallback(() => {
    // Fires at most once: the live toast is consumed with the press.
    const current = live.current;
    release();
    current?.onAction?.();
  }, [release]);

  const pressStart = useCallback(() => {
    at.current.pressing = true;
  }, []);
  const pressEnd = useCallback(() => {
    const s = at.current;
    const pending = s.pending;
    s.pressing = false;
    s.pending = 0;
    if (pending > 0 && s.heldOn) setLift((was) => Math.max(was, pending));
  }, []);

  const lifted = lift > 0 ? ({ "--toast-lift": `${lift}px` } as CSSProperties) : undefined;
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div
        className={
          held ? (heldOn ? "toast oh-toast toast-held on" : "toast oh-toast toast-held") : "toast-slot"
        }
        role="status"
        aria-live="polite"
        aria-labelledby={held ? `${ids}held` : undefined}
        style={lifted}
        onPointerDown={pressStart}
        onPointerUp={pressEnd}
        onPointerCancel={pressEnd}
        onPointerLeave={pressEnd}
      >
        {/* Each sentence is its own node, keyed per show: a repeat of the same words is a new
            node in the polite region, so it is announced again. */}
        {held ? (
          <>
            <span key={held.key} id={`${ids}held`}>
              {held.message}
            </span>
            <button
              type="button"
              className="toast-act oh-toast-act"
              aria-keyshortcuts={held.actionKey}
              onClick={fireAction}
            >
              {held.action}
            </button>
          </>
        ) : null}
      </div>
      <div
        ref={noticeEl}
        className={noticeOn ? "toast oh-toast on" : "toast oh-toast"}
        role="status"
        aria-live="polite"
        aria-labelledby={notice ? `${ids}notice` : undefined}
      >
        {notice ? (
          <span key={notice.key} id={`${ids}notice`}>
            {notice.message}
          </span>
        ) : null}
        {notice?.dismiss ? (
          <button type="button" className="toast-act oh-toast-act" onClick={endNotice}>
            {notice.dismiss}
          </button>
        ) : null}
      </div>
    </ToastContext.Provider>
  );
}
