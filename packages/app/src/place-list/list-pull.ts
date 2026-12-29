/** A list's Pull new mail: the frame's one pull, as the rail holds it, else the mail ground's. */
import { useContext, useEffect, useReducer } from "react";
import { FACTS_POLL_MS, useLastMailCheck } from "@ohmail/app-logic/mail-state/mail-state-binding";
import { watchClockRestore } from "@ohmail/app-logic/session/day-clock";
import { usePull } from "@ohmail/app-logic/session/pull-new-mail";
import { clockOf, dateTimeStamp, dayValue } from "@ohmail/app-logic/text/format";
import { FrameContext } from "../frame/commands.js";
import { useFramePull } from "../frame/rail-pull.js";
import { useLocale, useText, useTimeZone } from "../text/index.js";

export interface ListPull {
  /** What a press does, or what became of the last one ("Checking…", "Up to date"). */
  readonly label: string;
  readonly busy: boolean;
  /** A mailbox could not be checked: the label says so, and a press leads to that mailbox's settings. */
  readonly failed: boolean;
  readonly onPress: () => void;
}

/** Null where there is no pull. `ground`: the list may use the mail ground's pull where the rail holds none. */
export function useListPull(ground: boolean): ListPull | null {
  const rail = useFramePull();
  const frame = useContext(FrameContext)?.api;
  const binding = usePull();
  const t = useText("ohbox");
  const ts = useText("sync");
  const mailbox = binding?.result?.mailboxId;
  const failed = mailbox !== undefined;
  if (rail) return { label: rail.label, busy: rail.busy, failed, onPress: rail.onPress };
  if (!ground || !binding) return null;
  return {
    label: binding.pulling ? ts("pulling") : binding.result ? ts(binding.result.key) : t("list.pull"),
    busy: binding.pulling,
    failed,
    onPress:
      mailbox && frame
        ? () => frame.commands.go({ place: "settings", sub: "mailboxes", words: { mailbox } })
        : binding.pull,
  };
}

/** "Checked 09:24", while it is shown and the facts behind it are fresh: a label that stays up asks again. */
export function useLastMailCheckLabel(shown: boolean): string | undefined {
  const checked = useLastMailCheck(usePull()?.checks);
  const t = useText("ohbox");
  const locale = useLocale();
  const timeZone = useTimeZone();
  const [, askAgain] = useReducer((asked: number) => asked + 1, 0);
  useEffect(() => {
    if (!shown) return;
    const timer = setInterval(askAgain, FACTS_POLL_MS);
    /* A tab back from the bfcache or a slept clock: ask again at once, the interval stays asleep. */
    const stopWatch = watchClockRestore(askAgain);
    return () => {
      clearInterval(timer);
      stopWatch();
    };
  }, [shown]);
  if (!shown || checked === null) return undefined;
  /* Another day than now in the reader's zone: the clock alone reads as this morning's. */
  const when =
    dayValue(checked, timeZone) === dayValue(new Date().toISOString(), timeZone)
      ? clockOf(checked, timeZone)
      : dateTimeStamp(new Date(checked), timeZone, locale);
  return t("list.checked", { when });
}
