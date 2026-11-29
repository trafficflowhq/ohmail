/**
 * THE UNSUBSCRIBE QUESTION: Screen out or Spam on a sender whose letters offer a one-click unsubscribe asks before
 * anything leaves the first time. It explains who sends the request and what it affects.
 */
import { PILE_VERB_KEY, type ScreenerView } from "@ohmail/app-logic/screener";
import { displayAddress, displayDomainLabel } from "@ohmail/app-logic/text/idn";
import { Dialog } from "@ohmail/ui/base";
import { useFrame } from "../../frame/commands.js";
import { useText } from "../../text/index.js";

export function Unsubscribe({ view }: { view: ScreenerView }) {
  const t = useText("screener");
  const screening = useText("screening");
  const { host } = useFrame();
  const ask = view.ask?.kind === "unsub" ? view.ask : null;
  const from = host.capabilities.unsubscribeFrom;
  const dest = ask?.dest === "spam" ? "spam" : "screened";
  const claim = ask?.claim ?? "none";
  const conditional = claim === "may_send";
  const title = t(`place.unsub.${dest}${conditional ? "Maybe" : ""}`);
  const place = conditional ? t(PILE_VERB_KEY[dest]) : title;
  const how =
    from === "service" ? t("place.unsub.service") : from === "computer" ? t("place.unsub.computer") : null;
  const confirm = conditional ? screening("unsubCommitMaybe") : title;
  let explanation: string | null = null;
  if (ask?.scope === "domain") {
    explanation = screening(claim === "sends" ? "unsubDomain" : "unsubDomainMaybe", {
      domain: displayDomainLabel(ask.sender.from.address),
      senders: ask.senders,
      place,
    });
  } else if (ask !== null) {
    explanation = screening(claim === "sends" ? "unsubSender" : "unsubSenderMaybe", {
      sender: displayAddress(ask.sender.from.address),
      place,
    });
  }
  return (
    <Dialog
      open={ask !== null}
      onClose={() => view.answerUnsub(false)}
      title={title}
      hot
      line={t(conditional ? "place.unsub.finalMaybe" : "place.unsub.final")}
      keysOn="cancel"
      confirm={{ label: confirm, onPress: () => view.answerUnsub(true) }}
      cancel={{ label: t("cancel") }}
    >
      {explanation !== null || how !== null ? (
        <>
          {explanation === null ? null : <p className="oh-text">{explanation}</p>}
          {how === null ? null : <p className="oh-text">{how}</p>}
        </>
      ) : null}
    </Dialog>
  );
}
