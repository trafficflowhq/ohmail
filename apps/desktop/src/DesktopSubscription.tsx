/**
 * THE SUBSCRIPTION PANE ON THE CLOUD DOOR — the same one row the browser tab shows. This window used to
 * render the plan, the renewal date, a storage meter and a managed-AI switch; none of that is this
 * program's business, and the entitlements port answers where the operator's own page is. A pane and not
 * an omission: an absent entry reads as "this product does not have
 * that". Absent when there is no page to link to — see {@link useDesktopManageOffer} for why that
 * decision is the GATE's. THE ADDRESS IS MINTED BY THE PRESS: it used to be minted by the MOUNT, so
 * every launch asked for a link nobody had asked to follow. The offer is read without minting; the
 * address is asked for on the press, and drawn as a link the person's own click opens. What is stored
 * and what the mail needs is Settings → Storage's, below (`useDesktopStorageDoor`), from the same access read.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { useTranslations } from "next-intl";
import { aiCreditsOf, type AiCredits } from "@ohmail/app/settings/ai";
import { Button } from "@ohmail/ui/base";
import { SettingLine, SettingsSheet } from "@ohmail/ui/mail";
import type { StorageDoor } from "@ohmail/app/account";
import { useMailboxFacts } from "@ohmail/app-logic/mail-state/mail-state-binding";
import { useLocale } from "@ohmail/app/text";
import { standingSaid } from "@ohmail/app/frame";
export type { StorageFacts };
import type { StorageChange } from "../../webapp/app/shell/StorageNotice";
import { openWeb } from "./native.js";

import { ACCESS_REFUSED_STATUS, ACCOUNT_ACCESS_PATH, bridgeFetch } from "./bridge-fetch.js";
import type { FactorFacts, PlanFacts } from "@ohmail/app/settings";
import { readSessionWithRetry } from "@ohmail/app-logic/session/read-session";
import { QUIET_RETURN_MS, RETURN_DEBOUNCE_MS, useAccessSchedule } from "@ohmail/app-logic/doors/wall-lift";
import { linkHref, useRenderedLinks } from "@ohmail/letter-body/links";
import { storageFactsOf, storageFiguresOf, formatStoragePrice, type StorageFacts } from "../../webapp/app/shell/storage-state";
import { reuseSweepLinesOf, type ReuseSweepLine } from "../../webapp/app/shell/reuse-sweeps";

/**
 * The hosted route this pane addresses, root-relative like every path in this window.
 *
 * Exported for the reason the pane it replaces exported its own: the engine must FORWARD it on
 * this door rather than answer it from the mirror, which knows nothing about an account's
 * standing. `desktop-settings-census.test.ts` reads it.
 */
export const MANAGE_LINK_PATH = "/account/manage-link";

/**
 * The read the OFFER is made of — forwarded on the same door, and it mints nothing.
 *
 * `metered: false` is a host that operates no such program, which is exactly the condition
 * {@link MANAGE_LINK_PATH} answers 404 on. Nothing this window already holds answers it: the
 * status frame carries the door's KIND (`flavor`), and a server somebody runs themselves can
 * operate a program while a managed door whose program is absent answers `metered: false`; the
 * engine's own `/health` is about the session; `/hello`'s wire shape is frozen. DEFINED ON THE
 * DOOR and re-exported here — the suggest transport asks it too, and one route spelled twice drifts.
 */
export { ACCOUNT_ACCESS_PATH };

/** What the entitlements lock answers a refused account. See {@link useDesktopManageOffer}. */
const ACCESS_REFUSED = ACCESS_REFUSED_STATUS;

/** What the mint answers where no such page is served, or for an account nobody knows. */
const NO_MANAGE_SURFACE = 404;

export interface ManageOffer {
  /** Whether to build the pane at all — the GATE reads this and hands in the node. */
  manageOffered: boolean;
  /** Take the pane away for the rest of this session: the press found nowhere to go. */
  withdrawManage: () => void;
  /** The same answer's storage block (`storage-state.ts`), for the emptied-text notice; null for none. */
  storage: StorageFacts | null;
  aiCredits: AiCredits | null;
  /** The same answer's lifecycle state. */
  lifecycleState: string | null;
  planFacts?: PlanFacts;
  /** Ask again now, after a storage write (a dismissal, the mails switch). */
  reread: () => void;
}

/** What the offer knows: nothing yet (a failed read leaves it here), or an answer's verdict. */
type OfferState = "unknown" | "offered" | "not-offered";

/**
 * DOES THIS ACCOUNT'S DOOR SERVE A SUBSCRIPTION PAGE — the offer, not the address, and A HOOK THE GATE
 * CALLS rather than a `return null` inside the pane: `SettingsView` grows the nav entry from the PROP
 * being present, so a node that renders nothing still puts "Subscription" in the nav above an empty
 * pane. Any ANSWER settles it — `metered`, a 402 (a program that refused this account, whose way back
 * the lock leaves open), `metered:false`, no hosted account — and only a FAILED read leaves it unknown.
 * A return to the window asks again through the shell's own schedule: at once while unknown, else after
 * the quiet floor, which keeps the storage block (the emptied-text notice's facts) current.
 */
export function useDesktopManageOffer(accountDoor: boolean, scope: string | null): ManageOffer {
  const [state, setState] = useState<OfferState>("unknown");
  const [storage, setStorage] = useState<StorageFacts | null>(null);
  const [credits, setCredits] = useState<{ scope: string | null; value: AiCredits | null } | null>(null);
  const [plan, setPlan] = useState<{ scope: string | null; facts: PlanFacts } | null>(null);
  /** The account door an answer belongs to: one for an earlier door is dropped. */
  const door = useRef(0);
  const flight = useRef<Promise<boolean> | null>(null);
  /** When the last answer came; the return floor counts from it. */
  const answeredAt = useRef(0);
  /** The press found nowhere to go: the pane stays away for this door. */
  const withdrawn = useRef(false);
  const readOffer = useCallback((): Promise<boolean> => {
    // One read at a time: the mount's and a return's join, so a return inside it asks nothing more.
    if (flight.current !== null) return flight.current;
    const asked = door.current;
    const read = (async (): Promise<boolean> => {
      let next: OfferState | null = null;
      let body = null as {
        metered?: unknown; access?: unknown; aiCredits?: unknown; storage?: unknown; lifecycle?: { state?: unknown; trialEndsAt?: string; graceUntil?: string }; trialProgress?: PlanFacts["trialProgress"];
      } | null;
      try {
        const res = await bridgeFetch(ACCOUNT_ACCESS_PATH);
        if (res.status === ACCESS_REFUSED) next = "offered";
        else if (res.ok) {
          body = (await res.json()) as NonNullable<typeof body>;
          next = body?.metered === true ? "offered" : "not-offered";
        }
      } catch { /* no answer: still unknown */ }
      if (next === null || asked !== door.current) return false;
      answeredAt.current = Date.now();
      setState(withdrawn.current ? "not-offered" : next);
      const facts = body?.metered === true ? storageFactsOf(body.storage) : null;
      setStorage(facts);
      setCredits({ scope, value: body?.metered === true && body.access === "open" ? aiCreditsOf(body.aiCredits, body.lifecycle) : null });
      const offer = facts?.offer;
      setPlan({ scope, facts: {
        state: typeof body?.lifecycle?.state === "string" ? body.lifecycle.state : undefined,
        plan: offer?.current?.plan, interval: offer?.interval, trialProgress: body?.trialProgress,
        trialEndsAt: body?.lifecycle?.trialEndsAt, graceUntil: body?.lifecycle?.graceUntil,
      } });
      return true;
    })().finally(() => { if (flight.current === read) flight.current = null; });
    flight.current = read;
    return read;
  }, [scope]);
  useEffect(() => {
    door.current += 1;
    flight.current = null;
    answeredAt.current = 0;
    withdrawn.current = false;
    /* NO ACCOUNT DOOR, NO ASK. A standalone install and one paired to another computer have no
       hosted account and no server holding this state, so asking would put a route on the wire
       that nothing behind this door serves. Any offer an earlier door made goes with it. */
    setStorage(null);
    setCredits(null);
    setPlan(null);
    if (!accountDoor) {
      setState("not-offered");
      return;
    }
    setState("unknown");
    void readOffer();
  }, [accountDoor, readOffer]);
  /* A return to the window asks again: at once while no answer has come, then on the web strip's
     quiet floor, so a session that crosses the storage cap draws the notice. Never on a clock.
     While a notice about the account stands (the last two days of a trial, the day after its end, a
     failed payment) every return asks, as the web's does while its notice is drawn: a person who has
     just paid in the browser comes back to this window, and it must not go on saying that the trial
     ends or has ended. Read at the return, because a trial enters its last two days by the clock. */
  const standing = plan?.scope === scope ? plan.facts : null;
  useAccessSchedule({
    read: accountDoor ? readOffer : undefined,
    minute: null,
    owner: null,
    returnFloor: () => (state === "unknown" || standingSaid(standing) !== null ? RETURN_DEBOUNCE_MS : QUIET_RETURN_MS),
    lastAsked: () => answeredAt.current,
  });
  // A withdrawal holds for the session: a later answer does not bring the pane back.
  const withdrawManage = useCallback(() => { withdrawn.current = true; setState("not-offered"); }, []);
  const reread = useCallback(() => { void readOffer(); }, [readOffer]);
  const planFacts = accountDoor && plan?.scope === scope ? plan.facts : undefined;
  return {
    manageOffered: state === "offered", withdrawManage, storage, lifecycleState: planFacts?.state ?? null, planFacts, reread,
    aiCredits: accountDoor && scope !== null && credits?.scope === scope ? credits.value : null,
  };
}

/** What the account door's one session read says: whose account, and the reuse sweeps to tell. */
export interface HostedSessionRead {
  accountId: string | null;
  address: string | null;
  displayName: string | null;
  factors?: FactorFacts;
  reuseSweeps: readonly ReuseSweepLine[];
}

const NO_HOSTED_SESSION: HostedSessionRead = {
  accountId: null,
  address: null,
  displayName: null,
  reuseSweeps: [],
};

/**
 * The hosted account's id, for Help & contact's diagnostics, and the reuse sweeps this sign-in is
 * told of: `GET /auth/session`, forwarded on the account door, and again on `recheck` (the
 * notice asks while shown). The profile identifies the account in the sidebar and Desktop Settings.
 */
export function useHostedSession(accountDoor: boolean, key: string | null): HostedSessionRead & { recheck: () => Promise<void> } {
  const [read, setRead] = useState<{ key: string | null; value: HostedSessionRead } | null>(null);
  const readAgain = useRef<(() => Promise<void>) | null>(null);
  const recheck = useCallback(async () => { await readAgain.current?.(); }, []);
  useEffect(() => {
    setRead(null);
    if (!accountDoor) return undefined;
    const request = new AbortController();
    const ask = async (): Promise<void> => {
      try {
        const res = await readSessionWithRetry(bridgeFetch, request.signal);
        const body = res.ok
          ? ((await res.json()) as { user?: { accountId?: unknown; email?: unknown; displayName?: unknown; twofaEnrolled?: FactorFacts }; reuseSweeps?: unknown } | null)
          : null;
        const named = body?.user?.accountId;
        if (!request.signal.aborted && typeof named === "string" && named !== "") {
          const email = body?.user?.email;
          const displayName = body?.user?.displayName;
          const enrolled = body?.user?.twofaEnrolled;
          setRead({
            key,
            value: {
              accountId: named,
              factors: enrolled ? {
                totp: enrolled.totp, webauthn: enrolled.webauthn,
                recoveryCodes: enrolled.recoveryCodes, recoveryCount: enrolled.recoveryCount,
              } : undefined,
              address: typeof email === "string" && email.trim() ? email : null,
              displayName: typeof displayName === "string" ? displayName.trim() || null : null,
              reuseSweeps: reuseSweepLinesOf(body?.reuseSweeps),
            },
          });
        }
      } catch { /* no answer: the block keeps what it said */ }
    };
    let inFlight: Promise<void> | null = null;
    readAgain.current = () => (inFlight ??= ask().finally(() => { inFlight = null; }));
    void readAgain.current();
    return () => {
      readAgain.current = null;
      request.abort();
    };
  }, [accountDoor, key]);
  // Enrollment happens in the browser. Refresh on return, coalescing focus and visibility events.
  useAccessSchedule({
    read: accountDoor ? async () => { await recheck(); return false; } : undefined,
    minute: null,
    owner: null,
  });
  return { ...(accountDoor && read?.key === key ? read.value : NO_HOSTED_SESSION), recheck };
}

/** Nothing drawn yet. */
const NO_LINKS: readonly string[] = [];

/**
 * THE MINTED ACCOUNT PAGE, AS A LINK THE PERSON PRESSES. The shell opens a link only on the
 * person's own click or key press, and the mint answers after a round trip to the engine, past the
 * second or so WebKit still counts a press: so the press draws the address ({@link AccountPageLink})
 * and the person's click or Enter on it is the open. It stays reported until the next mint or the
 * unmount, so the click the shell judges finds it; followed, the control that mints comes back.
 */
export interface MintedPage {
  /** The address drawn as a link, or null: nothing minted, or already followed. */
  href: string | null;
  /** Keep the address a mint answered and draw it; `false` when it is no http(s) address. */
  show: (url: string) => boolean;
  /** The person followed the drawn link. */
  followed: () => void;
}

export function useMintedPage(): MintedPage {
  const [minted, setMinted] = useState<{ href: string; drawn: boolean } | null>(null);
  useRenderedLinks(minted === null ? NO_LINKS : [minted.href]);
  const show = useCallback((url: string): boolean => {
    const href = linkHref(url);
    if (href === null) return false;
    setMinted({ href, drawn: true });
    return true;
  }, []);
  const followed = useCallback(() => {
    setMinted((was) => (was === null ? was : { href: was.href, drawn: false }));
  }, []);
  return { href: minted !== null && minted.drawn ? minted.href : null, show, followed };
}

/** The minted page, drawn: a `_blank` link with the focus, so Enter opens it as a click does. */
export function AccountPageLink(
  { href, label, onFollow }: { href: string; label: string; onFollow: () => void },
): ReactElement {
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => { link.current?.focus(); }, [href]);
  return <Button ref={link} href={href} outside onFollow={onFollow}>{label}</Button>;
}

export function DesktopSubscription({
  onNowhere, storageOffer, openStorage,
}: {
  onNowhere: () => void;
  storageOffer?: NonNullable<StorageFacts["offer"]> | null;
  openStorage?: () => Promise<void>;
}) {
  const t = useTranslations("settings");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { href, show, followed } = useMintedPage();
  const change = useDesktopStorageChange(openStorage);
  const addon = storageOffer?.addon;
  const current = storageOffer?.current;
  /** The pane can be left mid-press; nothing may set state after that. */
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const press = useCallback(async () => {
    setBusy(true);
    setFailed(false);
    try {
      const res = await bridgeFetch(MANAGE_LINK_PATH, { method: "POST" });
      // A 404 is the one refusal that is an ANSWER: there is no such page, so the pane goes.
      // Everything else — the proxy's offline 503, a server that broke, a refused mint — is a
      // sentence, because the page may well exist and the person asked for it.
      if (!res.ok) {
        if (!alive.current) return;
        if (res.status === NO_MANAGE_SURFACE) onNowhere();
        else setFailed(true);
        return;
      }
      const body = (await res.json()) as { url?: unknown };
      // A URL is a non-empty STRING or it is nothing, and nothing is the 404 by another route.
      if (typeof body.url === "string" && body.url.length > 0) {
        if (alive.current && !show(body.url)) setFailed(true);
        return;
      }
      if (alive.current) onNowhere();
    } catch {
      // On a MOUNT this was nothing a person could act on and was swallowed; on a PRESS it is
      // the one thing they are owed, because they asked and something has to be said.
      if (alive.current) setFailed(true);
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [onNowhere, show]);

  return (
    <SettingsSheet title={t("webBillingTitle")}>
      {failed ? <p className="acct-warn" role="alert">{t("subscriptionManageFailed")}</p> : null}
      {storageOffer?.canChange && addon && current && current.addonUnits < addon.maxUnits ? (
        <SettingLine label={t("storageAddonName")} tag={t("storageTagAddon")}>
          <Button kind="two" size="s" icon="plus" onPress={change.press}>{t("storageAddStorage")}</Button>
        </SettingLine>
      ) : null}
      {change.note}
      <SettingLine label={t("subscription")}>
        {href !== null
          ? <AccountPageLink href={href} label={t("subscriptionOpen")} onFollow={followed} />
          : (
            <Button kind="quiet" size="s" disabled={busy} onPress={() => void press()}>
              {t("subscriptionManage")}
            </Button>
          )}
      </SettingLine>
    </SettingsSheet>
  );
}

/** The storage choices: a card put away, the storage mails off or on. */
export const ACCOUNT_STORAGE_PATH = "/account/storage";
const JSON_HEADERS = { "content-type": "application/json" };

/** Write one storage choice over the bridge; `true` when the account took it. */
export async function writeStorageChoice(body: { dismiss: string } | { mail: boolean }): Promise<boolean> {
  try {
    const res = await bridgeFetch(ACCOUNT_STORAGE_PATH, { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify(body) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * CHANGE PLAN AND ADD STORAGE in this window: the page that changes the plan is minted only after a
 * recent second factor, which this window cannot assert. So the press opens
 * Settings → Storage in the browser, where the factor is asked and the page minted.
 */
export function useDesktopStorageChange(openServer?: () => Promise<void>): StorageChange {
  const t = useTranslations("settings");
  const [noBrowser, setNoBrowser] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const press = useCallback(() => {
    setNoBrowser(false);
    const opened = openServer ? openServer() : openWeb("storage");
    void opened.catch(() => { if (alive.current) setNoBrowser(true); });
  }, [openServer]);
  const note = noBrowser ? <p className="acct-warn" role="alert">{t(openServer ? "webNoBrowserServer" : "webNoBrowser")}</p> : null;
  return { press, busy: false, note };
}

/** The access block already belongs to this window. Billing changes open the account's protected browser page. */
export interface DesktopStorageInput {
  facts: StorageFacts | null;
  linksOut: boolean;
  reread: () => void;
  openServer?: (() => Promise<void>) | undefined;
}

export function useDesktopStorageDoor({ facts, linksOut, reread, openServer }: DesktopStorageInput): StorageDoor {
  const roster = useMailboxFacts();
  const locale = useLocale();
  const t = useTranslations("settings");
  return useMemo(() => {
    const figures = facts && storageFiguresOf(facts, {
      locale, roster,
      price: (amount, offer) => t(offer.interval === "year" ? "storagePriceYear" : "storagePriceMonth", {
        price: formatStoragePrice(amount, offer.currency, locale),
      }),
    });
    return {
      figures: { read: () => figures, subscribe: () => () => undefined },
      async setMail(on) {
        const ok = await writeStorageChoice({ mail: on });
        if (ok) reread();
        return ok;
      },
      async change() {
        if (!linksOut) return { ok: false, word: "failed" };
        try {
          await (openServer ? openServer() : openWeb("storage"));
          return { ok: true, value: "left" };
        } catch {
          return { ok: false, word: "said", said: t(openServer ? "webNoBrowserServer" : "webNoBrowser") };
        }
      },
    } satisfies StorageDoor;
  }, [facts, locale, roster, t, linksOut, openServer, reread]);
}
