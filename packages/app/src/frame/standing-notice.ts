/**
 * THE ACCOUNT'S STANDING, as the frame's notice, for every host alike: a payment that failed, and the day after a
 * trial's end while the service still organizes, each with the day it organizes until. The service's own words for
 * the state and its own dates; this reading promotes nothing by a clock of its own. The web's tab, the desktop
 * window and the phone say the same sentence, because one account must not read two accounts of itself on two
 * devices.
 *
 * `toBilling` is the way to the subscription pane, where the host has one to go to. A store build has none (App
 * Store Review Guideline 3.1.1: no button, link or other call to action that leads to a purchase outside the
 * store), so there the notice states the fact and offers only to be put away.
 */
import { useState } from "react";
import { dayStamp } from "@ohmail/app-logic/text/format";
import { useLocale, useText, useTimeZone } from "../text/index.js";
import type { FrameNotice } from "./notice-contract.js";

/** What the access read says of the account: the lifecycle's state and its two dates, as the service sent them. */
export interface AccountStanding {
  readonly state?: string | null;
  readonly trialEndsAt?: string | null;
  readonly graceUntil?: string | null;
}

/** What the standing has to say, and the day it holds until where the service named one. */
export interface StandingSaid {
  readonly kind: "payment" | "grace";
  readonly until: string | null;
}

const dated = (iso: string | null | undefined): string | null =>
  typeof iso === "string" && Number.isFinite(Date.parse(iso)) ? iso : null;

/** The notice a standing earns, or none. Pure, so the table is a test. */
export function standingSaid(standing: AccountStanding | null | undefined): StandingSaid | null {
  if (!standing) return null;
  if (standing.state === "past_due") return { kind: "payment", until: dated(standing.graceUntil) };
  // A day of grace with no day to name says nothing: "organizing until" needs its date.
  if (standing.state === "grace" && dated(standing.graceUntil) !== null) {
    return { kind: "grace", until: dated(standing.graceUntil) };
  }
  return null;
}

/**
 * The notice itself. Put away, it stays away for this mount and this deadline: a new state or a new day is a new
 * notice.
 */
export function useStandingNotice(
  standing: AccountStanding | null | undefined,
  toBilling: (() => void) | null,
): FrameNotice | null {
  const t = useText("frame");
  const locale = useLocale();
  const zone = useTimeZone();
  const [away, setAway] = useState<string | null>(null);
  const said = standingSaid(standing);
  if (said === null) return null;
  const about = `${said.kind}:${said.until ?? ""}`;
  if (away === about) return null;
  const hide = { label: t("notice.hide"), kind: "quiet" as const, onPress: () => setAway(about) };
  return {
    kind: said.kind,
    hot: true,
    title: t(said.kind === "payment" ? "connection.payment.title" : "connection.grace.title"),
    ...(said.until === null
      ? {}
      : { line: t("connection.organizingUntil", { date: dayStamp(said.until, locale, zone) }) }),
    acts: toBilling === null ? [hide] : [{ label: t("connection.act.billing"), onPress: toBilling }, hide],
  };
}
