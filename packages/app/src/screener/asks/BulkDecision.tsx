import type { ScreenerView } from "@ohmail/app-logic/screener";
import { Dialog } from "@ohmail/ui/base";
import { useText } from "../../text/index.js";

/** The question before several senders are turned away in one press, and before one-click requests are sent. */
export function BulkDecision({ view }: { view: ScreenerView }) {
  const t = useText("screener");
  const ask = view.ask && view.ask.kind !== "unsub" ? view.ask : null;
  const applying = ask?.kind === "applySuggestions";
  const screened = ask?.kind === "picked";
  const picked = screened || ask?.kind === "pickedSpam";
  const count = ask?.senders.length ?? 0;
  const requests = ask?.unsubscribeCount ?? 0;
  return (
    <Dialog
      open={ask !== null}
      onClose={() => view.answerBulk(false)}
      title={t(screened ? "askScreenPicked" : applying ? "askApplySuggestions" : "askAllSpam", { count })}
      line={
        requests > 0
          ? t(picked ? "askPickedUnsubscribe" : "bulkUnsubscribeConfirm", { count: requests })
          : t(screened ? "askScreenPickedNote" : "askAllSpamNote")
      }
      hot={!screened && !applying}
      keysOn="cancel"
      confirm={{
        label: t(screened ? "pileScreenOut" : applying ? "askApplySuggestionsYes" : "askAllSpamYes", {
          count,
        }),
        onPress: () => view.answerBulk(true),
      }}
      cancel={{ label: t("cancel") }}
    />
  );
}
