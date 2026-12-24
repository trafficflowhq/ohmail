"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { AiPane, useAiDoor, type AiDoor, type AiCredits } from "@ohmail/app/settings/ai";
import { SELF_HOST_BUILD } from "../../hello";
import { TextFromIntl } from "../../shell/LocaleContext";
import { useRefusalSentence } from "../refusal-sentence";
import { aiChoiceOf } from "./ai-choice";

/** The account's AI switches, with any budget already supplied by the access read. */
export function AiSection({ owner, draftReplies, usage, credits, toPlans }: {
  owner?: string | null;
  usage?: import("@ohmail/wire").MonthlyAiUsage;
  credits?: AiCredits | null;
  toPlans?: () => void;
  draftReplies?: { enabled: boolean; set(next: boolean): Promise<void> };
}) {
  const tr = useTranslations("aiRefusal");
  const sentence = useRefusalSentence();
  const door = useMemo<AiDoor | null>(() => owner === null ? null : ({
    ...aiChoiceOf(owner).door, messageFor: sentence,
  }), [owner, sentence]);
  return <TextFromIntl><AccountAi door={door} {...{ owner, draftReplies, usage, credits, toPlans }} noModelSaid={tr("noModel")} /></TextFromIntl>;
}

function AccountAi({ owner, door, draftReplies, usage, credits, toPlans, noModelSaid }: Parameters<typeof AiSection>[0] & {
  door: AiDoor | null;
  noModelSaid: string;
}) {
  const { model, saveDraft } = useAiDoor(door);
  return <AiPane
    model={model}
    noModelSaid={noModelSaid}
    usage={usage}
    credits={credits}
    toPlans={toPlans}
    draftReplies={draftReplies && {
      enabled: draftReplies.enabled, toggle: (next) => saveDraft(() => draftReplies.set(next)),
    }}
    cloudModel={!SELF_HOST_BUILD && owner != null && model.enabled === true && model.problem === null}
  />;
}
