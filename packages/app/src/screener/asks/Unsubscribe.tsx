/**
 * THE UNSUBSCRIBE QUESTION: Screen out or Spam on a sender whose letters offer a one-click unsubscribe asks before
 * anything leaves the first time. One line says whom it reaches and that it cannot be taken back; for a whole domain a
 * second says the rule's reach, and that the sender sees this computer is added only where it is so.
 */
import type { ScreenerView } from "@ohmail/app-logic/screener";
import { displayAddress, displayDomainLabel } from "@ohmail/app-logic/text/idn";
import { Dialog } from "@ohmail/ui/base";
import { useFrame } from "../../frame/commands.js";
import { useText } from "../../text/index.js";

export function Unsubscribe({ view }: { view: ScreenerView }) {
  const t = useText("screener");
  const screening = useText("screening");
  const { host } = useFrame();
  const ask = view.ask?.kind === "unsub" ? view.ask : null;
  const conditional = ask?.claim === "may_send";
  const title = t(`place.unsub.${ask?.dest === "spam" ? "spam" : "screened"}${conditional ? "Maybe" : ""}`);
  const address = ask?.sender.from.address ?? "";
  const who =
    ask?.scope === "domain"
      ? t("place.unsub.many", { domain: displayDomainLabel(address), senders: ask.senders })
      : displayAddress(address);
  return (
    <Dialog
      open={ask !== null}
      onClose={() => view.answerUnsub(false)}
      title={title}
      hot
      line={t(conditional ? "place.unsub.finalMaybe" : "place.unsub.final", { who })}
      keysOn="cancel"
      confirm={{
        label: conditional ? screening("unsubCommitMaybe") : title,
        onPress: () => view.answerUnsub(true),
      }}
      cancel={{ label: t("cancel") }}
    >
      {ask?.scope === "domain" ? <p className="oh-text">{t("place.unsub.domainRule")}</p> : null}
      {host.capabilities.unsubscribeFrom === "computer" ? (
        <p className="oh-text">{t("place.unsub.computer")}</p>
      ) : null}
    </Dialog>
  );
}
