"use client";

/**
 * The invite, opened — one form, one submit, and the person has an account. The operator minted
 * `<origin>/join/invite#<token>`; this page takes the token out of the fragment, asks for the three things an account
 * is, and drives `POST /pair/redeem` → `POST /auth/register` → an enrollment session → `/join`, resuming at the
 * second-factor step.
 */

/**
 * `SetupScreen`'s proven ceremony minus the token field, one submit for the same reason: the pairing token is
 * SINGLE-USE, so a two-screen flow would strand anyone who fell between. A register refusal after a successful redeem
 * KEEPS the minted code, keyed to the address it is bound to, so a retry re-uses it; changing the address after that
 * point is the one unrecoverable edit, refused with the true remedy (ask for a fresh link).
 */

/**
 * The threat posture, plainly: possession of the link IS the invitation — handed over a channel the operator already
 * trusts — and everything else bounds a leak. The token rides the FRAGMENT (never sent in a request; a `?token=`
 * query is refused outright so the safe shape cannot regress); the fragment is scrubbed from the address bar the
 * moment it is in state (`JoinScreen`'s `?code=` discipline); the token is single-use, expires and is revocable, and
 * the redeem's email-bound invite code lives fifteen minutes; only the redeem carries the raw token in its
 * JSON body. Opening checks the hash. `middleware.ts` serves this path under the strict nonce CSP to protect the
 * fragment from injected scripts.
 */

/**
 * A wrong or spent token gets THIS form's sentence: the wire message ("ask whoever minted it") names nobody, and the
 * person holding an invite link knows exactly one human to ask.
 */

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { apiConfigured, auth, codeOf, pair } from "../../../api-client";
import { checkAnswered, revokedWipeSettled } from "../../../revoked-door";
import { readOwnerMarker } from "@ohmail/app-logic/storage/owner-cookie";
import { useSaidNow } from "../../said-now";
import { registerSaid } from "../signup-refusals";
import { usePendingSignOut, type PendingSignOut } from "../../login/pending-sign-out";

/** What this page knows as it reads and checks the link. */
export type Phase = "reading" | "form" | "missing" | "reopen" | "unusable" | "unconfigured";

/** What the invite's ceremony shows, and its acts. The link's token never leaves it. */
export interface InviteCeremony {
  phase: Phase;
  busy: boolean;
  error: string | null;
  email: string;
  setEmail(v: string): void;
  displayName: string;
  setDisplayName(v: string): void;
  password: string;
  setPassword(v: string): void;
  pending: PendingSignOut;
  submit(e: { preventDefault(): void }): void;
}

export function useInviteDoor(): InviteCeremony {
  const t = useTranslations("joinInvite");
  const join = useTranslations("join");
  const locale = useLocale() === "de" ? "de" : "en";
  const router = useRouter();

  const [phase, setPhase] = useState<Phase>("reading");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useSaidNow({ t, join });

  /** The pairing token, held in state and nowhere else once the address bar is scrubbed. */
  const [link, setLink] = useState<{ token: string } | null>(null);
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  /** A redeem that succeeded while register did not — kept so a retry never re-burns the token. */
  const [minted, setMinted] = useState<{ code: string; email: string } | null>(null);

  // The ref keeps the second Strict Mode effect pass from treating a scrubbed link as missing.
  const linkRead = useRef(false);
  useEffect(() => {
    if (!apiConfigured()) {
      setPhase("unconfigured");
      return;
    }

    const readInvite = () => {
      if (linkRead.current) return;
      // Only the fragment carries an invite. The history entry remembers that a link was opened.
      const fragment = window.location.hash.slice(1).trim();
      if (fragment === "") {
        setPhase(window.history.state?.inviteOpened === true ? "reopen" : "missing");
        return;
      }
      linkRead.current = true;
      // Reopening the same fragment starts a fresh eligibility check.
      setLink({ token: fragment });
      setError(null);
      window.history.replaceState(
        { inviteOpened: true },
        "",
        `${window.location.pathname}${window.location.search}`,
      );
      setPhase("reading");
    };

    readInvite();
    // Reopening the original link in this tab may only change the fragment.
    window.addEventListener("hashchange", readInvite);
    return () => window.removeEventListener("hashchange", readInvite);
  }, []);

  useEffect(() => {
    if (!link) return;
    const check = new AbortController();
    void pair.checkInvite(link.token, check.signal).then(
      (live) => {
        if (check.signal.aborted) return;
        if (!live) {
          linkRead.current = false;
          setLink(null);
        }
        setPhase(live ? "form" : "unusable");
      },
      () => {
        if (!check.signal.aborted) {
          linkRead.current = false;
          setLink(null);
          setPhase("reopen");
        }
      },
    );
    return () => check.abort();
  }, [link]);

  /**
   * As the page opens, link or no link: a sign-out this browser asked for and the server never confirmed
   * (`login/pending-sign-out.tsx`) is finished at its door, never read; every other jar is asked, as /join
   * does, so a revoke it carries starts its wipe now. The press stops either through `stopFinish`/`stopCheck`.
   */
  const pending = usePendingSignOut();
  const stopFinish = useRef<(() => void) | null>(null);
  const checkOut = useRef<Promise<unknown> | null>(null);
  const stopCheck = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!apiConfigured()) return;
    if (readOwnerMarker().kind !== "signed-out") {
      const abort = new AbortController();
      stopCheck.current = () => abort.abort();
      checkOut.current = auth.session({ signal: abort.signal }).catch(() => undefined);
      return () => abort.abort();
    }
    let cancelled = false;
    stopFinish.current = () => { cancelled = true; };
    void pending.finish(() => cancelled);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `pending.finish` is the page's for its life
  }, []);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!link) return;
    const { token } = link;
    void (async () => {
      setBusy(true);
      setError(null);
      try {
        stopFinish.current?.();
        // The session is asked within one bound before the token is spent (under a pending sign-out it is
        // refused here, unsent); a revoke it meets, or one a closed page left owed, is wiped first.
        await checkAnswered(checkOut.current, (signal) => auth.session({ signal }));
        stopCheck.current?.();
        await revokedWipeSettled();
        if (!await pending.settle()) return;
        const address = email.trim();
        // The redeem answers the server's NORMALIZED recipient (trimmed, lowercased — the
        // mail port's rule), and `minted.email` stores that answer verbatim. So the "same
        // address?" question is asked normalized on both sides: a retry that only changes
        // the casing is the same address and must re-use the kept code, not be refused as
        // spent-for-somebody-else. Review finding, watched red.
        const norm = (s: string): string => s.trim().toLowerCase();
        let code = minted !== null && norm(minted.email) === norm(address) ? minted.code : null;
        if (code === null && minted !== null) {
          // The token was already spent for a DIFFERENT address. Re-redeeming cannot work and
          // the register below would refuse the mismatched code — say the real remedy instead.
          setError((w) => w.t("tokenSpent", { email: minted.email }));
          return;
        }
        if (code === null) {
          try {
            const out = await pair.redeemInvite({ token, email: address });
            code = out.invite.code;
            // The SERVER's copy of the address, not this form's: it is the one the invite is
            // actually bound to, and the one the spent-token refusal should name.
            setMinted({ code, email: out.invite.email });
          } catch (err) {
            // The one wire refusal that needs this form's own sentence — see the header.
            if (codeOf(err) === "pairing_invalid") {
              linkRead.current = false;
              setError((w) => w.t("badToken"));
            } else {
              setError((w) => registerSaid(err, w.join));
            }
            return;
          }
        }
        // A wipe whose renewal answered past the bound, and a sign-out pressed in another tab during the redeem.
        await revokedWipeSettled();
        if (!await pending.settle()) return;
        await auth.register({
          email: address, password, displayName: displayName.trim(), inviteCode: code,
          locale, // the account keeps the language this page was read in
        });
        setPassword("");
        // The invite path answers an enrollment session; `/join` resumes at the factor step
        // and carries the ceremony through recovery codes and the first mailbox. `replace`,
        // not `push`: this form must not sit in the back stack once its token is spent.
        router.replace("/join");
      } catch (err) {
        setError((w) => registerSaid(err, w.join));
      } finally {
        setBusy(false);
      }
    })();
  };

  return {
    phase, busy, error, email, setEmail, displayName, setDisplayName, password, setPassword, pending, submit,
  };
}
