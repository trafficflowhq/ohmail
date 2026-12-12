/**
 * WHAT THE LETTER ASKS OF YOU, over its first sheet where Action opened it: the bolt, the check's one line, and the
 * date it is due, whole at the end.
 */
import { Icon } from "@ohmail/ui/base";
import type { ActionVisit } from "@ohmail/app-logic/reading";
import { dueDay } from "../action/due.js";
import { useLocale, useText } from "../text/index.js";
import "./action-line.css";

export function ActionLine({ action }: { action: ActionVisit | null }) {
  const t = useText("action");
  const locale = useLocale();
  if (action === null) return null;
  const { reason, deadline } = action.line;
  return (
    <p className="rd-action-line">
      <Icon name="bolt" size={18} className="rd-action-bolt" />
      <span className="rd-action-what">{reason}</span>
      {deadline ? <b className="rd-action-by">{t("row.by", { date: dueDay(locale, deadline) })}</b> : null}
    </p>
  );
}
