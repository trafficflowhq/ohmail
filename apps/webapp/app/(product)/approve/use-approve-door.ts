"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { pendApiOwner } from "../../api-client";
import type { StepUpFactor } from "@ohmail/app/doors/step-up";
import { readOwner } from "@ohmail/app-logic/storage/owner-cookie";
import { ApiError, OFFLINE_CODE, SESSION_UNCHECKED, apiConfigured, auth, type DesktopApprovalDTO } from "../../api-client";
import { listenBrowserSession } from "../../signed-out-signal";
import { isBusy, retryBusy } from "../../retry-busy";
import { useRefusalSentence } from "../refusal-sentence";
import { clearFailedReturn, handOver } from "./hand-over";
import { declinePending, rememberDecline, finishDecline, listenForDecline, rememberApprovalRequest, type ApprovalEntry } from "./approval-return";
import { isOwnerAbsent, useSettledOwner, type Settled } from "./settle-owner";
import { sessionIsDead } from "@ohmail/app-logic/session/session-truth";

export type Phase = "idle" | "signingIn" | "stepUp" | "done" | "tooLate" | "readFailed" | "declining" | "checkingDecline" | "gone" | "denied";

/** What the approval's ceremony holds and does: exactly what its page reads. */
interface View {
  asked: DesktopApprovalDTO | null;
  loading: boolean;
  remaining: number;
  phase: Phase;
  browserCode: string | null;
  copied?: boolean | undefined;
  handingOver: boolean;
  busy: boolean;
  error: string | null;
  note: string | null;
  /** The account the confirm binds, while the page is settled on it. */
  named: string | null;
  /** A busy server's wait: when the next ask goes out, and the seconds to it. */
  retryAt: number | null;
  retryIn: number;
  authenticator: boolean;
}

export interface ApproveCeremony extends View {
  settled: Settled;
  app: "ohmail" | "ohcal";
  copyCode(): Promise<void>;
  switchCode(): void;
  confirm(code?: string): void;
  deny(): void;
  settleAgain(): void;
  /** The step-up's three answers: the confirm retried, the prompt closed, a late factor thrown away. */
  stepUpVerified(factor?: StepUpFactor): void;
  stepUpCancelled(): void;
  stepUpDiscarded(): void;
}

/** Losing the account binding also closes this tab's access to the request and its digits. */
function cannotAct(err: ApiError): boolean {
  return err.status === 404 || err.status === 410 || (err.status === 0 && err.code !== OFFLINE_CODE);
}

function expiryKey(platform: string | undefined, phone: boolean | undefined) {
  if (platform === "Android" || platform === "iOS" || phone) return "expiredPhone";
  return "expired";
}

const EMPTY: View = {
  asked: null, loading: true, remaining: 0, phase: "idle", browserCode: null, handingOver: false,
  busy: false, error: null, note: null, named: null, retryAt: null, retryIn: 0, authenticator: false,
};

// A callback belongs to one reading of one account, even if a later reading finds the same id.
// Changing account or choosing Not me retires the entire attempt before starting another.
interface Attempt {
  request: string;
  account: Settled;
  decision: "review" | "decline";
  controller: AbortController;
  expires: number;
  pendingCode?: string | undefined;
  wake?: (() => void) | undefined;
}

function stop(a: Attempt | null) {
  a?.controller.abort();
  a?.wake?.();
}

function useApprovalAttempt(request: string, entry: ApprovalEntry) {
  pendApiOwner(readOwner());
  const router = useRouter();
  const t = useTranslations("approve");
  const [view, setView] = useState(EMPTY);
  const { phase } = view;
  const reviewing = phase === "idle" || phase === "stepUp" || phase === "readFailed";
  const checking = reviewing || phase === "checkingDecline";
  const { settled, resettle } = useSettledOwner(Boolean(request) && apiConfigured() && checking);
  const active = useRef<Attempt | null>(null);
  const start = useCallback((decision: Attempt["decision"]): Attempt => {
    stop(active.current);
    const a = { request, account: settled, decision, controller: new AbortController(), expires: 0 };
    active.current = a;
    return a;
  }, [request, settled]);
  const review = useCallback(() => {
    const a = active.current;
    return a?.account === settled && a.request === request && a.decision === "review" &&
      !a.controller.signal.aborted ? a : null;
  }, [request, settled]);
  const show = useCallback((a: Attempt, next: Partial<View>) => {
    if (!a.controller.signal.aborted) setView(v => ({ ...v, ...next }));
  }, []);
  const holdDecline = useCallback((pending: boolean) => {
    const previous = active.current;
    if (!previous || previous.controller.signal.aborted || (pending && previous.decision === "decline")) return;
    const a = start("decline");
    show(a, { ...EMPTY, loading: false, phase: "declining", error: pending ? t("declineFailed") : null });
    if (pending) return;
    // Another tab cleared its reminder. Only the server knows whether the app got there first.
    const { signal } = a.controller;
    void auth.desktopApproval(request, { signal }).catch(err => {
      if (signal.aborted) return;
      if (isOwnerAbsent(err)) return;
      if (!(err instanceof ApiError) || (err.code !== "approval_denied" && err.code !== "approval_used")) return;
      finishDecline(request);
      show(a, { phase: err.code === "approval_denied" ? "denied" : "tooLate", error: null });
      stop(a);
    }).finally(() => show(a, { error: t("declineFailed") }));
  }, [request, show, start, t]);
  useEffect(() => listenForDecline(request, holdDecline), [request, holdDecline]);

  // A storage event can arrive after the next send, recovery or handover.
  const mayProceed = (a: Attempt) => {
    if (a.controller.signal.aborted) return false;
    if (!declinePending(a.request)) return true;
    holdDecline(true);
    return false;
  };
  const settleAgain = useCallback(() => {
    const a = review();
    if (!a) return;
    stop(a);
    setView(EMPTY);
    resettle();
  }, [review, resettle]);

  useEffect(() => {
    clearFailedReturn();
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) { clearFailedReturn(); window.location.reload(); }
    };
    window.addEventListener("pageshow", restore);
    return () => { stop(active.current); window.removeEventListener("pageshow", restore); };
  }, []);

  useEffect(() => {
    if (phase === "signingIn") {
      if (sessionIsDead()) {
        rememberApprovalRequest(request, Date.now(), entry);
        router.replace("/login");
      }
      return;
    }
    if (settled.kind === "none") {
      if (!checking || entry.afterSignIn) return;
      rememberApprovalRequest(request, Date.now(), entry);
      router.replace("/login");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new verdict starts a return
  }, [settled, phase, checking]);

  return { view, settled, start, review, show, mayProceed, resettle, settleAgain };
}

type Approval = ReturnType<typeof useApprovalAttempt>;

// A press during a busy wait wakes this attempt alone.
function retry(a: Attempt, show: Approval["show"]) {
  return {
    signal: a.controller.signal,
    onWait: (ms: number) => show(a, { retryIn: Math.max(1, Math.ceil(ms / 1000)), retryAt: Date.now() + ms }),
    sleep: (ms: number) => new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer);
        a.wake = undefined;
        show(a, { retryAt: null });
        resolve();
      };
      const timer = setTimeout(done, ms);
      a.wake = done;
    }),
  };
}

function useApprovalTimers(c: Approval, phone: boolean | undefined) {
  const { review, show, settleAgain, settled } = c;
  const { asked, retryAt, browserCode, phase } = c.view;
  const t = useTranslations("approve");
  useEffect(() => {
    const a = review();
    if (!a || settled.kind !== "owner" || !asked || (phase !== "idle" && phase !== "stepUp")) return;
    const check = () => {
      if (readOwner() !== settled.accountId) settleAgain();
    };
    const unsubscribe = listenBrowserSession(check);
    window.addEventListener("focus", check);
    check();
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((a.expires - Date.now()) / 1000));
      if (remaining > 0) show(a, { remaining });
      else {
        show(a, { ...EMPTY, loading: false, phase: "gone", error: t(expiryKey(asked.platform, phone)) });
        stop(a);
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => { clearInterval(id); unsubscribe(); window.removeEventListener("focus", check); };
  }, [settled, asked, phase, settleAgain, phone, review, show, t]);

  useEffect(() => {
    const a = review();
    if (!a || retryAt === null) return;
    const id = setInterval(() => show(a, { retryIn: Math.max(1, Math.ceil((retryAt - Date.now()) / 1000)) }), 1000);
    return () => clearInterval(id);
  }, [review, retryAt, show]);

  useEffect(() => {
    const a = review();
    if (!a || !browserCode) return;
    const timer = setTimeout(() => show(a, { handingOver: false }), 10_000);
    return () => clearTimeout(timer);
  }, [review, show, browserCode]);
}

type Sentence = (err: unknown) => string;

function useRequestRead(c: Approval, phone: boolean | undefined, sentenceFor: Sentence) {
  const { settled, start, show, settleAgain, review } = c;
  const { asked, browserCode, authenticator, phase } = c.view;
  const t = useTranslations("approve");
  useEffect(() => {
    if (settled.kind !== "owner" || phase !== "idle") return;
    const a = start("review");
    const { request, controller: { signal } } = a;
    if (!c.mayProceed(a)) return;
    void auth.session({ signal }).then(
      ({ user }) => { if (user.accountId === settled.accountId && user.email) show(a, { named: user.email }); },
      () => { /* Keep the name blank when it cannot be checked. */ },
    );
    void (async () => {
      try {
        const dto = await retryBusy(() => auth.desktopApproval(request, { signal }), retry(a, show));
        if (!c.mayProceed(a)) return;
        a.expires = Date.now() + dto.expiresIn * 1000;
        const recovered = dto.browserCodePending ? await auth.recoverDesktopApproval(request, signal) : null;
        if (recovered && !c.mayProceed(a)) return;
        if (recovered && (recovered.expiresIn <= 0 || Date.now() >= a.expires)) {
          show(a, { phase: "gone", error: t(expiryKey(dto.platform, phone)) });
          return;
        }
        if (recovered && !/^\d{6}$/.test(recovered.browserCode ?? "")) { show(a, { phase: "readFailed" }); return; }
        // The released service sent a network verdict before it advertised any proof fields.
        const released = dto.network === "different" && !dto.approved &&
          !dto.proofReturn && !("legacyApproval" in dto) && !("codeRequired" in dto) && !("bindingRequired" in dto) &&
          !("browserCodeAvailable" in dto) && !("browserCodePending" in dto) && !("browserCode" in dto);
        show(a, {
          asked: released ? { ...dto, legacyApproval: true } : dto,
          remaining: dto.expiresIn,
          phase: !dto.approved && dto.proofReturn && dto.network !== "unknown" && dto.stepUpRequired ? "stepUp" : "idle",
          handingOver: !!recovered?.browserCode && window.location.hash === "#returned",
          browserCode: recovered?.browserCode ?? null,
        });
      } catch (err) {
        if (signal.aborted) return;
        if (isOwnerAbsent(err)) { settleAgain(); return; }
        if (err instanceof ApiError && err.status === 401 && sessionIsDead()) show(a, { phase: "signingIn" });
        else if (err instanceof ApiError && err.code === "approval_used" && window.location.hash === "#returned") show(a, { phase: "done" });
        else if (err instanceof ApiError && cannotAct(err)) show(a, { phase: "gone", error: sentenceFor(err) });
        else show(a, { phase: "readFailed" });
      } finally {
        show(a, { loading: false });
      }
    })();
    return () => stop(a);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one read per settled account
  }, [settled, start]);

  // Only the server's single spend confirms delivery, including after a typed return.
  useEffect(() => {
    const a = review();
    if (!a || (!browserCode && !asked?.approved) || phase !== "idle") return;
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const dto = await auth.desktopApproval(a.request, { signal: ctl.signal });
        if (ctl.signal.aborted || a.controller.signal.aborted) return;
        if (browserCode && (asked?.proofReturn || authenticator || asked?.bindingRequired || asked?.browserCodePending) && !dto.browserCodePending) {
          show(a, dto.confirmedElsewhere ? { browserCode: null, asked: dto } : { browserCode: null, asked: null, phase: "readFailed" });
          return;
        }
      } catch (err) {
        if (ctl.signal.aborted || a.controller.signal.aborted) return;
        if (isOwnerAbsent(err)) { settleAgain(); return; }
        if (err instanceof ApiError && (err.status === 401 || cannotAct(err))) {
          if (err.status === 401) show(a, { browserCode: null, asked: null, phase: sessionIsDead() ? "signingIn" : "readFailed" });
          else if (err.code === "approval_used") show(a, { browserCode: null, phase: "done" });
          else show(a, { browserCode: null, asked: null, phase: "gone", error: sentenceFor(err) });
          return;
        }
      }
      timer = setTimeout(poll, 2000);
    };
    timer = setTimeout(poll, 2000);
    return () => { ctl.abort(); clearTimeout(timer); };
  }, [review, show, browserCode, phase, asked, authenticator, settleAgain, sentenceFor]);
}

function useApprovalSentence(platform: string | undefined, phone: boolean | undefined, app: string): Sentence {
  const refusalSentence = useRefusalSentence();
  const t = useTranslations("approve");
  return useCallback((err: unknown): string => {
    if (err instanceof ApiError) {
      if (err.code === "approval_expired") return t(expiryKey(platform, phone));
      if (err.code === "account_locked") return t("locked");
      if (err.code === "approval_code") return t("checkDeviceCode", { app });
      if (err.code === "approval_network") return t("sameNetworkRequired");
      if (err.code === "approval_used") return t("used");
      if (err.code === "approval_denied") return t("denied");
      if (err.status === 404) return t("notFound");
      // The renewal met a fault: the session is unread, and a reload asks again.
      if (err.code === SESSION_UNCHECKED) return t("signInUnchecked");
      if (isBusy(err)) return t("busyGaveUp");
    }
    return refusalSentence(err);
  }, [platform, phone, app, refusalSentence, t]);
}

export function useApproveDoor(request: string, entry: ApprovalEntry): ApproveCeremony {
  const t = useTranslations("approve");
  const c = useApprovalAttempt(request, entry);
  const { view, settled, review, start, show, settleAgain, resettle } = c;
  const { asked, authenticator } = view;
  // Only the stored grant says which access the person is approving.
  const app = asked?.scope === "calendar" ? "ohcal" : "ohmail";
  const sentenceFor = useApprovalSentence(asked?.platform, entry.phone, app);
  useRequestRead(c, entry.phone, sentenceFor);
  useApprovalTimers(c, entry.phone);

  const confirm = (code?: string): void => {
    const a = review();
    if (!a || !asked || asked.approved || ((asked.proofReturn || asked.legacyApproval) && asked.network === "unknown")) return;
    const { signal } = a.controller;
    const reverse = !asked.proofReturn && asked.network === "different" && !asked.legacyApproval;
    if (reverse && (!asked.browserCodeAvailable || (asked.bindingRequired && !code))) return;
    if (!reverse && asked.codeRequired && (!code || asked.network !== "same")) return;
    if (authenticator && (!asked.totpProof || !code)) return;
    a.pendingCode = authenticator ? undefined : code;
    if (a.wake) { a.wake(); return; }
    show(a, { busy: true, error: null, note: null });
    void (async () => {
      try {
        const proof = authenticator ? asked.totpProof : undefined;
        const mayProceed = () => c.mayProceed(a);
        const result = await retryBusy(() => {
          if (!mayProceed()) throw signal.reason;
          return auth.confirmDesktopApproval(request, code, reverse, proof, signal);
        }, { replaySafe: !authenticator, ...retry(a, show) });
        if (!mayProceed()) return;
        if (result.browserCode || asked.proofReturn || reverse || authenticator) {
          const shown = result.browserCode ?? (await auth.recoverDesktopApproval(request, signal)).browserCode;
          if (!result.browserCode && !mayProceed()) return;
          if (shown && /^\d{6}$/.test(shown) && Date.now() < a.expires) {
            const handingOver = !!asked.proofReturn && asked.network === "same" && handOver(request, asked.proofReturn, shown);
            show(a, { handingOver, browserCode: shown });
          } else show(a, { asked: null, phase: "gone", error: t(expiryKey(asked.platform, entry.phone)) });
        } else show(a, { asked: { ...asked, approved: true } });
      } catch (err) {
        if (signal.aborted) return;
        if (isOwnerAbsent(err)) { settleAgain(); return; }
        if (err instanceof ApiError && err.status === 403 && err.code === "step_up_required") {
          show(a, { phase: "stepUp" });
        } else if ((asked.proofReturn || asked.legacyApproval) && err instanceof ApiError && err.code === "approval_network") {
          show(a, { asked: { ...asked, network: "unknown" } });
        } else if (authenticator && err instanceof ApiError && err.code === "credential_refused") {
          show(a, { error: t("checkAuthenticator") });
        } else if (err instanceof ApiError && err.status === 401) {
          show(a, sessionIsDead() ? { phase: "signingIn", asked: null } : { error: t("signInUnchecked") });
        } else if (err instanceof ApiError && cannotAct(err)) {
          show(a, { phase: "gone", asked: null, error: sentenceFor(err) });
        } else show(a, { error: sentenceFor(err) });
      } finally {
        show(a, { busy: false, retryAt: null });
      }
    })();
  };

  const deny = (): void => {
    if (view.phase === "declining" ? view.busy : view.phase !== "checkingDecline" && !review()) return;
    const a = start("decline");
    const remembered = rememberDecline(request);
    show(a, { ...EMPTY, phase: "declining", loading: false, busy: true, asked });
    const end = (phase: "denied" | "tooLate" | "gone", error: string | null = null) => {
      if (phase !== "gone") finishDecline(request);
      show(a, { phase, error, asked: phase === "gone" ? null : asked, busy: false, retryAt: null });
      stop(a);
    };
    void (async () => {
      try {
        await retryBusy(() => auth.denyDesktopApproval(request), { replaySafe: true, ...retry(a, show) });
        if (!a.controller.signal.aborted) end("denied");
      } catch (err) {
        if (a.controller.signal.aborted) return;
        if (isOwnerAbsent(err)) {
          if (!remembered) return end("gone", t("declineUnsent"));
          show(a, { phase: "checkingDecline", busy: false, error: t("declineFailed") });
          resettle();
        } else if (err instanceof ApiError && err.status === 401 && sessionIsDead()) {
          if (!remembered) return end("gone", t("declineUnsent"));
          show(a, { phase: "signingIn" });
        } else if (err instanceof ApiError && err.code === "approval_denied") end("denied");
        else if (err instanceof ApiError && err.code === "approval_used") end("tooLate");
        else if (err instanceof ApiError && cannotAct(err)) end("gone", sentenceFor(err));
        else show(a, { busy: false, error: t(remembered ? "declineFailed" : "declineUnsent") });
      }
    })();
  };

  return {
    ...view, app, settled, confirm, deny, settleAgain,
    error: settled.kind === "none" && entry.afterSignIn ? t("phoneSessionMissing") : view.error,
    copyCode: async () => {
      const a = review();
      if (!a || !view.browserCode || !c.mayProceed(a)) return;
      try { await navigator.clipboard.writeText(view.browserCode); show(a, { copied: true }); }
      catch { show(a, { copied: false }); }
    },
    switchCode: () => {
      const a = review();
      if (a) show(a, { authenticator: !authenticator, phase: !authenticator && asked?.stepUpRequired ? "stepUp" : "idle", error: null, note: null });
    },
    stepUpVerified: factor => {
      const a = review();
      if (!a || !asked) return;
      show(a, { phase: "idle", asked: { ...asked, stepUpRequired: false } });
      // The optional device proof is separate. Never reuse a factor.
      if (!authenticator) confirm(a.pendingCode);
      else if (factor === "code") show(a, { note: t("checkAuthenticator") });
    },
    stepUpCancelled: () => {
      const a = review();
      if (a) show(a, { authenticator: false, phase: "idle" });
    },
    stepUpDiscarded: () => {
      const a = review();
      if (a) show(a, { phase: "idle", note: t("stepUpDiscarded") });
    },
  };
}
