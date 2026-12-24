/**
 * EVERYONE AT A DOMAIN, WHERE SOMEBODY THERE HAS A RULE OF THEIR OWN: one question before anything moves, in the
 * system's form for one of two. Each answer says how many letters it moves; keeping their rules stands first.
 */
import { useState } from "react";
import type { ContactQuestion } from "@ohmail/app-logic/press";
import { displayDomainLabel } from "@ohmail/app-logic/text/idn";
import { Dialog, RadioLines } from "@ohmail/ui/base";
import { useText } from "../../text/index.js";

type Answer = "keep" | "remove";

export function OthersQuestion({
  question,
  place,
  address,
  onAnswer,
  onClose,
}: {
  question: ContactQuestion;
  place: string;
  address: string;
  onAnswer: (answer: Answer) => void;
  onClose: () => void;
}) {
  const t = useText("screening");
  const [answer, setAnswer] = useState<Answer>("keep");
  const everyone = t("scopeDomain", { domain: displayDomainLabel(address) });
  const moves = (count: number) => t("cardMoves", { count });
  return (
    <Dialog
      open
      title={t("resolveTitleDetail", { place, detail: t("ruleInside", { senders: question.senders }) })}
      onClose={onClose}
      cancel={{ label: t("cancel") }}
      confirm={{ label: t("resolveGo", { place }), onPress: () => onAnswer(answer) }}
    >
      <RadioLines<Answer>
        label={t("resolveChoiceAria")}
        value={answer}
        onChange={setAnswer}
        options={[
          { value: "keep", label: t("resolveInsideKeepTitle"), note: moves(question.moves.keep) },
          {
            value: "remove",
            label: t("ruleLine", { condition: everyone, place }),
            note: `${moves(question.moves.remove)} · ${t("resolveInsideAllNote", { rules: question.rules.length })}`,
          },
        ]}
      />
    </Dialog>
  );
}
