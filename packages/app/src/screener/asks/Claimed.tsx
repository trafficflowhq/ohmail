/**
 * THE LETTERS THAT CLAIMED TO BE A COMPANY, reviewed: each with who and what, the claim's own sentence (at a domain
 * anyone can register, it says so), and Put back; Put back all for the batch. A press asks the model, which asks the
 * install that organizes the mailbox where this one does not; while one is in flight the presses wait.
 */
import { headStamp, readerZone } from "@ohmail/app-logic/reader";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { isSharedDomain, type ImpersonationFiledNotice } from "@ohmail/app-logic/screener";
import { Dialog } from "@ohmail/ui/base";
import { Rows as KitRows } from "@ohmail/ui/mail";
import { useFrame } from "../../frame/commands.js";
import { MailRow } from "../../place-list/MailRowMenu.js";
import { useLocale, useText } from "../../text/index.js";
import { useScreenerAbove } from "../contract.js";

const domainOf = (from: string | null): string => {
  const at = (from ?? "").lastIndexOf("@");
  return at < 0 ? "" : (from ?? "").slice(at + 1).toLowerCase();
};

export function Claimed({
  notice,
  returnFocus,
}: {
  notice: ImpersonationFiledNotice;
  returnFocus: () => HTMLElement | null;
}) {
  const t = useText("screener");
  const locale = useLocale();
  const { commands } = useFrame();
  const above = useScreenerAbove();
  const count = notice.items.length;
  /* The Screener's address carries no open letter: the letter opens as its sender on the Spam shelf, with the review
     closed first so nothing is left standing over it. */
  const openLetter = (id: string): void => {
    const row = above.model.spam.find((r) => r.sender.held.some((m) => m.id === id));
    notice.close();
    if (row) above.select("spam", row.sender.id);
    commands.go({ place: "screener", sub: "spam" });
  };
  const now = new Date();
  return (
    <Dialog
      open={notice.open}
      onClose={notice.toggle}
      returnFocus={returnFocus}
      title={t("impersonationFiled", { count })}
      list
      confirm={{
        label: t("impersonationPutBackAll", { count }),
        disabled: notice.busy,
        onPress: () => notice.putBack(notice.items.map((i) => i.messageId)),
      }}
      keysOn="cancel"
      cancel={{ label: t("impersonationHide") }}
      said={
        notice.said === "failed"
          ? { line: t("impersonationFailed"), refused: true }
          : notice.said === "requested"
            ? { line: t("impersonationRequested") }
            : undefined
      }
    >
      <div className="sc-claimed-rows">
        <KitRows group>
          {notice.items.map((i) => {
            const domain = domainOf(i.from);
            const values = { brand: i.brand ?? "", domain };
            const from = displayAddress(i.from ?? "");
            /* A filing with no company or no sender cannot fill those words: it keeps a sentence of its own. */
            const reason =
              values.brand.trim() === ""
                ? t("impersonationFiled", { count: 1 })
                : domain === ""
                  ? t("aiReasonChip.impersonation", values)
                  : isSharedDomain(`x@${domain}`)
                    ? t("senderCheck.impersonationShared", values)
                    : t("senderCheck.impersonation", values);
            const stamp = headStamp(i.filedAt, now, readerZone(), locale, {
              yesterday: (time) => t("place.yesterday", { time }),
            });
            return (
              <MailRow
                key={i.messageId}
                messageId={i.messageId}
                who={from}
                people={[{ name: from, address: i.from ?? "" }]}
                subject={i.subject ?? ""}
                preview={reason}
                previewWrap
                when={stamp.short}
                whenTitle={stamp.full}
                own={{
                  label: t("impersonationPutBack"),
                  icon: "back",
                  onPress: () => {
                    if (!notice.busy) notice.putBack([i.messageId]);
                  },
                }}
                mark={{ id: i.messageId }}
                onOpen={() => openLetter(i.messageId)}
              />
            );
          })}
        </KitRows>
      </div>
    </Dialog>
  );
}
