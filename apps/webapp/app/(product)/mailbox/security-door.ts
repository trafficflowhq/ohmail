"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import type { Answer, SecurityDoor } from "@ohmail/app/account";
import { ApiError, auth, createPasskey, webauthnAvailable } from "../../api-client";
import { deviceLabel } from "../../device-label";
import { useRefusalSentence } from "../refusal-sentence";

type Refused = Exclude<Answer<never>, { ok: true }>;

/**
 * A REFUSED VERB OF THIS PANE, AS ITS WORD, read in this order: 403 `step_up_required` asks the factor (the
 * group's machine says a second one, right after a verified factor, as the way back in); any other 401 or 403 is the
 * way back in; everything else is said by the one renderer, in the reader's language.
 */
export function securityRefusal(err: unknown, say: (err: unknown) => string): Refused {
  if (err instanceof ApiError && err.status === 403 && err.code === "step_up_required") {
    return { ok: false, word: "factor" };
  }
  if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
    return { ok: false, word: "sign_in" };
  }
  return { ok: false, word: "said", said: say(err) };
}

/**
 * THE WEB'S SECURITY DOOR. What is enrolled is the session's own answer (`GET /auth/session`): a read that failed
 * is said and nothing is claimed in its place. New recovery codes (`POST /auth/2fa/recovery-codes {}`), an
 * authenticator's enrolment (`POST /auth/2fa/totp/enroll {}`, then `POST /auth/2fa/totp/activate {code}`) and its
 * removal (`DELETE /auth/2fa/totp`) are each one request, tried as they are: the server decides whether the factor
 * is asked. A passkey is made by the browser between two requests, and each is listed, renamed and removed by its id
 * (`/auth/passkeys`). The enrolment's address for a scanner is dropped here; only its key leaves this file.
 */
export function securityDoor(say: (err: unknown) => string, expectedOwner?: string | null): SecurityDoor {
  const tried = async <T>(call: () => Promise<T>): Promise<Answer<T>> => {
    try {
      return { ok: true, value: await call() };
    } catch (err) {
      return securityRefusal(err, say);
    }
  };
  return {
    async read() {
      try {
        // The session decides whether this was read: a list that did not come leaves the line that one passkey stands.
        const [{ user }, passkeys] = await Promise.all([
          auth.session({ expectedOwner }),
          auth.passkeys(expectedOwner).then(({ items }) => items, () => null),
        ]);
        const enrolled = user?.twofaEnrolled;
        return {
          ok: true,
          value: {
            passkey: Boolean(enrolled?.webauthn),
            ...(passkeys === null ? {} : { passkeys }),
            authenticator: Boolean(enrolled?.totp),
            recoveryCodes: Boolean(enrolled?.recoveryCodes),
            ...(enrolled?.recoveryCount === undefined ? {} : { recoveryCount: enrolled.recoveryCount }),
            ...(enrolled?.recoveryGeneration === undefined ? {} : { recoveryGeneration: enrolled.recoveryGeneration }),
          },
        };
      } catch (err) {
        return { ok: false, word: "said", said: say(err) };
      }
    },
    newCodes: () => tried(() => auth.recoveryCodes(expectedOwner)),
    startAuthenticator: () => tried(async () => ({ key: (await auth.totpEnroll(expectedOwner)).secret })),
    activate: (code) =>
      tried(async () => {
        await auth.totpActivate({ code }, expectedOwner);
        return null;
      }),
    removeAuthenticator: () =>
      tried(async () => {
        await auth.totpRemove(expectedOwner);
        return null;
      }),
    ...(webauthnAvailable() ? {
      addPasskey: (standing: () => boolean) => tried(async () => {
        const { options } = await auth.webauthnRegisterOptions({ expectedOwner });
        if (!standing()) return null;
        const credential = await createPasskey(options);
        await auth.webauthnRegisterVerify({ credential, label: deviceLabel() }, { expectedOwner });
        return null;
      }),
    } : {}),
    renamePasskey: (id: string, label: string) => tried(async () => {
      await auth.passkeyRename(id, label, expectedOwner);
      return null;
    }),
    removePasskey: (id: string) => tried(async () => {
      await auth.passkeyRemove(id, expectedOwner);
      return null;
    }),
  };
}

/** The web's Security door, its refusals said in the reader's language. */
export function useSecurityDoor(expectedOwner?: string | null): SecurityDoor {
  const say = useRefusalSentence();
  const t = useTranslations("accountSecurity");
  return useMemo(() => securityDoor((err) =>
    err instanceof DOMException && err.name === "InvalidStateError" ? t("passkeyHere") :
    err instanceof ApiError && err.status === 404 ? t("passkeyGone") :
    err instanceof ApiError && err.message === "cannot remove the last 2FA method" ? t("lastFactor") :
    err instanceof ApiError &&
    err.status === 422 &&
    err.code === "unprocessable" &&
    err.message === "invalid TOTP code"
      ? t("authenticatorCodeMismatch")
      : say(err), expectedOwner), [say, t, expectedOwner]);
}
