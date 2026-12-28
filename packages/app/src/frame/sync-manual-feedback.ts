import type { PullBinding } from "@ohmail/app-logic/session/pull-new-mail";
import type { Text } from "../text/index.js";

export function manualFeedback(pull: PullBinding, t: Text, canConfirm: boolean, name?: string | null) {
  if (pull.pulling) return pull.checking ? t("pullChecking", { count: pull.checking }) : t("pulling");
  if (pull.arrived) return t("pullArrived", { count: pull.arrived });
  if (name) return t(pull.result?.mailboxId ? "pullFailedFor" : "pullWaitingFor", { name });
  if (pull.result?.key === "pullFailed" || pull.result?.mailboxId) return t("pullFailed");
  if (pull.result?.key === "pullPaused") return t("pullPaused");
  if (pull.result?.key === "pullPending") return t("pullPending");
  if (canConfirm && pull.result?.key === "pullCurrent") return t("pullCurrent");
  return undefined;
}
