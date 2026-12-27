import { useText } from "../text/index.js";
import type { ActivityRow, SyncNotice } from "./sync-activity.js";

/** The rail's word for what all the rows together say: a notice first, then trouble, then progress. */
export function useRailLabel(rows: ActivityRow[], notice: SyncNotice, loading: boolean, current: boolean) {
  const t = useText("sync");
  const box = useText("mailboxes");
  if (notice === "signedOutHere") return t("signedOutLabel");
  if (notice === "staleCopy") return t("staleLabel");
  if (notice === "checksDelayed") return t("delayed");
  if (notice === "statusUnavailable") return box("status_error");
  if (notice) return t(notice);
  const problems = rows.filter((row) => row.issue);
  const count = problems.length;
  if (count) {
    const total = rows.length;
    if (problems.every((row) => row.issue === "waitingSignIn"))
      return count === total ? t("signInLabel") : t("needSignInCount", { count });
    if (
      problems.every(
        ({ issue }) =>
          issue === "timedOut" || issue === "serverUnavailable" || issue === "certificateRefused",
      )
    )
      return count === total ? t("unreachableLabel") : t("unreachableCount", { count, total });
    return count === total ? box("status_error") : t("affectedCount", { count, total });
  }
  if (loading) return t("loadingMail");
  return current ? box("upToDate") : t("pull");
}
