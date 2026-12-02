import type { MailState } from "@ohmail/app-logic/mail-state/mail-state";
import type { Text } from "../text/index.js";

/**
 * OUR OWN SIDE IS NOT FETCHING: an update, a backlog, a delay, as the frame's connection notice says it where no shell
 * gives its own words. These name ohmail Cloud; a shell that knows whose service it is says them itself
 * (`ConnectionReason`, from `connectionReason`). "Delayed since" needs the instant: without one the backlog's words
 * stand.
 */
export function serviceWords(mail: MailState, t: Text): { title: string; line: string } {
  const at = mail.asOf && !Number.isNaN(Date.parse(mail.asOf)) ? new Date(mail.asOf) : null;
  if (mail.serviceState === "updating")
    return { title: t("connection.serviceUpdating.title"), line: t("connection.serviceUpdating.line") };
  if (mail.serviceState === "delayed" && at !== null)
    return {
      title: t("connection.serviceDelayed.title", { time: at }),
      line: t("connection.serviceDelayed.line"),
    };
  return { title: t("connection.serviceCatchingUp.title"), line: t("connection.serviceCatchingUp.line") };
}
