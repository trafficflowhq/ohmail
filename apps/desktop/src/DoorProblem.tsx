/**
 * A DOOR'S REFUSAL, ON SCREEN — the sentence, and the host it named as a control. ONE
 * component for both doors, the whole reason it is a component: the standalone and
 * self-hosted doors are two screens over one product handed the same refusal, and each drew
 * its own `<p className="join-error">` from its own reading — one reader (`probeTlsRefusal`)
 * and one renderer is the structural "they must agree", held by
 * `desktop-door-tls-census.test.tsx`. THE HOST IS A CONTROL, not only a word: on a hostname
 * mismatch the probe can name the host that WOULD have worked (the vanity shape), and the
 * desktop made the person read it off a paragraph and re-type it. Pressing it fills the field
 */

/*
 * and nothing else — it sends nothing, dials nothing, skips no check; the next attempt
 * verifies strictly against it. Offered only where there is a field to fill: `onUse` absent
 * means this screen has nowhere to put it, and the sentence still names the host.
 */
import type { Ref } from "react";
import { Button, Icon } from "@ohmail/ui/base";
import { useTranslations } from "use-intl";
import { flushBeforeRestart, restartHold } from "@ohmail/app-logic/doors/app-update";

import { useRefusalAtThePress } from "@ohmail/app-logic/press/refusal-at-the-press";
import { updateAnswerSentence, updateVerbLabel } from "../../webapp/app/shell/update-answer";
import { useUpdateOffer } from "../../webapp/app/shell/UpdateLine";
import { DOOR_COPY } from "./door-copy.js";
import type { HostSuggestion } from "./doors.js";

/** Offer the updater's current action under a server refusal that requires a newer client. */
function useUpdateRemedy(problem: string | null): { label: string; act: () => void; detail?: string } | null {
  const offer = useUpdateOffer();
  const t = useTranslations("update");
  const press = offer?.act;
  if (!press || problem !== updateAnswerSentence("tooOld")) return null;
  if (offer.kind === "tooOld") {
    return { label: updateVerbLabel(offer.verb === "update" ? "update" : "reload"), act: press };
  }
  if (offer.kind === "available") return { label: t("lineUpdateAction"), act: press };

  const restart = async () => {
    await flushBeforeRestart();
    if (restartHold() === null) press();
  };
  if (offer.kind === "ready") return { label: t("lineRestartToUpdate"), act: () => void restart() };
  if (offer.kind !== "failed") return null;
  const detail =
    offer.failed === "download"
      ? t("downloadFailed")
      : offer.failed === "install"
        ? `${t("lineInstallFailed")}.`
        : t("failed");
  return {
    label: t("lineRetry"),
    act: offer.failed === "install" ? () => void restart() : press,
    detail,
  };
}

export function DoorRefusal({ children, ref }: { children: string; ref?: Ref<HTMLParagraphElement> }) {
  return (
    <p ref={ref} className="join-error oh-text oh-page-refusal" role="alert" tabIndex={-1}>
      <Icon name="warn" size={18} />
      <span>{children}</span>
    </p>
  );
}

export function DoorProblem({
  problem,
  suggestion,
  onUse,
  atPress = false,
}: {
  problem: string | null;
  /** The host the probe named, or null when the refusal named none. */
  suggestion?: HostSuggestion | null;
  /** Fill the field this suggestion belongs in. Absent where the screen has no such field. */
  onUse?: (suggestion: HostSuggestion) => void;
  /** Drawn between the last field and the button it answers, rather than above the form. */
  atPress?: boolean;
}): React.JSX.Element | null {
  /* Brought into view and focused as it appears, wherever the card draws it. */
  const said = useRefusalAtThePress<HTMLParagraphElement>(problem);
  const remedy = useUpdateRemedy(problem);
  if (!problem) return null;
  const offer = suggestion && onUse ? suggestion : null;
  return (
    <div className={atPress ? "join-error-note at-press" : "join-error-note"}>
      <DoorRefusal ref={said}>{problem}</DoorRefusal>
      {offer ? (
        <Button
          kind="two"
          size="s"
          type="button"
          onPress={() => onUse!(offer)}
        >
          {offer.transport === "smtp"
            ? DOOR_COPY.useSuggestedSmtpHost(offer.host)
            : DOOR_COPY.useSuggestedImapHost(offer.host)}
        </Button>
      ) : remedy ? (
        <>
          {remedy.detail ? <p className="join-error">{remedy.detail}</p> : null}
          <Button kind="two" size="s" type="button" onPress={remedy.act}>
            {remedy.label}
          </Button>
        </>
      ) : null}
    </div>
  );
}

/**
 * A HOSTED DOOR'S REFUSAL — the sentence as the hosted and the paired door have always drawn it, a
 * bare paragraph, and {@link DoorProblem}'s block only where the updater's verb stands under it.
 */
export function HostedDoorProblem({ problem }: { problem: string | null }): React.JSX.Element | null {
  const remedy = useUpdateRemedy(problem);
  if (!problem) return null;
  if (remedy === null)
    return (
      <DoorRefusal>{problem}</DoorRefusal>
    );
  return (
    <div className="join-error-note">
      <DoorRefusal>{problem}</DoorRefusal>
      {remedy.detail ? <p className="join-error">{remedy.detail}</p> : null}
      <Button kind="two" size="s" type="button" onPress={remedy.act}>
        {remedy.label}
      </Button>
    </div>
  );
}
