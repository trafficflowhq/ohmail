/** A rule on a subject for the sender of the open letter: the words, the place, and the mail already here. */
import { useId, useState } from "react";
import { contactScreening } from "@ohmail/app-logic/press";
import { browserOffline, queuedWaitOf } from "@ohmail/app-logic/press/queued-sentence";
import {
  RETRO_DEFAULT_ON,
  SCREENING_DESTS,
  type ScreeningDest,
} from "@ohmail/app-logic/press/sender-screening";
import {
  MAX_SUBJECT_TERM_CHARS,
  planSubjectRule,
  subjectOrganizerMissing,
  subjectRuleContext,
  subjectMatchCount,
  subjectRuleToast,
} from "@ohmail/app-logic/press/subject-rule";
import { PILE_KEY } from "@ohmail/app-logic/screener";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { Dialog, Field, RadioLines, Switch } from "@ohmail/ui/base";
import { useReport } from "../../frame/index.js";
import { useResultLookup } from "../../text/reader.js";
import { useText } from "../../text/index.js";

export function SubjectContact({
  input,
  context,
  places,
  onClose,
  nobody,
}: {
  input: Parameters<typeof contactScreening>[0];
  context: NonNullable<ReturnType<typeof subjectRuleContext>>;
  places: readonly { value: ScreeningDest; label: string }[];
  onClose: () => void;
  nobody: boolean;
}) {
  const t = useText("screening");
  const report = useReport();
  const lookup = useResultLookup();
  const [term, setTerm] = useState(context.token ?? context.subject);
  const [dest, setDest] = useState<ScreeningDest | null>(null);
  const [retro, setRetro] = useState(RETRO_DEFAULT_ON);
  const statusId = useId();
  const place = places.find((place) => place.value === dest)?.label ?? "";
  const confirm = () => {
    if (!dest) return;
    const live = subjectRuleContext(input.engine.verbRead(), input.seedId);
    if (!live || live.address.toLowerCase() !== input.address.toLowerCase() || !contactScreening(input))
      return;
    const plan = planSubjectRule(live, term, dest, "subject", retro);
    onClose();
    const send = (mutation: (typeof plan.mutations)[number]) =>
      input.press.fileAndRefresh(input.engine.mutate(mutation));
    void Promise.all(plan.mutations.map(send)).then((results) => {
      const words = lookup?.current;
      const say = words?.("screening") ?? t;
      const where = words ? words("screener")(PILE_KEY[dest]) : place;
      // An existing rule pressed with mail still in the Ohbox sends moves alone: count them.
      if (plan.already && results.length > 0) {
        const moved = results.filter((result) => result.status === "confirmed").length;
        const pending = results.filter(
          (result) => result.status === "queued" || result.status === "awaiting_organizer",
        ).length;
        const failed = results.filter((result) => result.status === "rolled_back").length;
        if (failed > 0) {
          report(say("toastMovePartial", { count: moved, place: where, failed }));
          return;
        }
        if (pending > 0) {
          report(say("toastMovePending", { count: moved, pending, place: where }));
          return;
        }
        if (moved > 0) report(say("subjectAlreadyFiled", { count: moved, place: where }));
        return;
      }
      const key = subjectRuleToast(plan, results[0]?.status ?? null, queuedWaitOf(results, browserOffline()));
      if (key) {
        report(
          say(key, {
            sender: displayAddress(live.address),
            term: plan.term,
            place: where,
            count: plan.matched,
          }),
        );
      }
    });
  };
  const where = t("subjectMatchCount", {
    hit: subjectMatchCount(context.messages, term),
    total: context.messages.length,
  });
  return (
    <Dialog
      open
      title={t("subjectAria")}
      line={displayAddress(context.address)}
      onClose={onClose}
      cancel={{ label: t("cancel") }}
      keysOn="cancel"
      confirm={{
        label: t("subjectConfirmGo"),
        onPress: confirm,
        disabled: !dest || term.trim() === "" || term.trim().length > MAX_SUBJECT_TERM_CHARS,
      }}
    >
      <Field
        label={t("subjectTermAria")}
        placeholder={t("subjectTermPlaceholder")}
        value={term}
        onChange={setTerm}
      />
      <p id={statusId} className="oh-text" role="status" aria-atomic="true">
        {where}
      </p>
      <RadioLines
        label={t("sectionWhere")}
        options={places}
        value={dest ?? ""}
        onChange={(value) => {
          setDest(SCREENING_DESTS.find((dest) => dest === value) ?? null);
        }}
      />
      <Switch label={t("retroToggleAria")} describedBy={statusId} on={retro} onChange={setRetro} />
      {nobody ? <p>{t(subjectOrganizerMissing)}</p> : null}
    </Dialog>
  );
}
