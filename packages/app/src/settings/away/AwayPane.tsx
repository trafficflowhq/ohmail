import { useId, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { Gloss } from "@ohmail/ui/body-parts";
import { Button, Dialog, Menu, MenuItem, RadioLines, Slot } from "@ohmail/ui/base";
import { SettingArea, SettingLine, SettingNote, SettingsSheet } from "@ohmail/ui/mail";
import { useText, type Text } from "../../text/index.js";
import {
  awayPilesAfter,
  awayEdited,
  refusedOf,
  type AwayAudience,
  type AwayModel,
  type AwayOutcome,
  type AwayRules,
  type AwayThrottle,
} from "./model.js";
import { AWAY_NAMESPACE } from "./namespace.js";
import "./away-piles-hint.css";

const AUDIENCES: readonly AwayAudience[] = ["screened_in", "everyone"];
const THROTTLES: readonly AwayThrottle[] = ["always", "per_message", "per_day", "per_week"];
const PILE_WORD = {
  ohbox: "pileOhbox",
  reads: "pileReads",
  receipts: "pileReceipts",
  screener: "pileScreener",
} as const;

/**
 * Settings › Away responder. Every control edits a draft; Save writes the whole row. The switch's note and every
 * refusal say which responder is STORED, and an unsaved edit says it has not reached it. A change waiting for its
 * answer is what the form shows, and the line at the foot says so: the note still says what is in force. There is one
 * Save: at the foot,
 * with its answer beside it, or on a phone (`discardEdit`) with Discard at the top, in reach while the form scrolls. A
 * held leave asks before the edit is dropped.
 */
export function AwayPane({
  model,
  rules,
  discardEdit,
  endOpen = false,
}: {
  readonly model: AwayModel;
  readonly rules: AwayRules;
  readonly discardEdit?: () => void;
  readonly endOpen?: boolean;
}) {
  const t = useText("away");
  const own = useText(AWAY_NAMESPACE);
  const settings = useText("settings");
  const pilesNoteId = useId();
  const { saved, draft, pending } = model.state;
  if (!saved || !draft) {
    return model.state.unreachable ? (
      <SettingsSheet wants={{ word: own("notRead"), line: t("unreachable") }} />
    ) : null;
  }
  const { outcome, travels } = model.state;
  const unsaved = awayEdited(model.state, rules);
  const save = (
    <Button kind="ink" size="s" disabled={pending} onPress={() => model.save()}>
      {pending ? t("saving") : t("save")}
    </Button>
  );
  const wants = unsaved
    ? {
        word: settings("notSaved"),
        line: travels ? t("unsavedWaiting") : saved.enabled ? t("unsavedStillOn") : t("unsavedStillOff"),
        acts: discardEdit ? (
          <>
            {save}
            <Button kind="quiet" size="s" disabled={pending} onPress={discardEdit}>
              {t("leaveDiscard")}
            </Button>
          </>
        ) : undefined,
      }
    : undefined;
  const pick = (event: ReactMouseEvent<HTMLButtonElement>) => model.pickEnd(event.currentTarget);

  return (
    <SettingsSheet wants={wants} keepActions={!!discardEdit}>
      <div className="away-form">
        <SettingLine
          label={t("title")}
          toggle={{ on: draft.enabled, onChange: (enabled) => model.edit({ enabled }) }}
          off={pending}
        />
        <SettingNote>{saved.enabled ? t("on") : t("off")}</SettingNote>
        <SettingArea
          label={t("bodyLabel")}
          value={draft.body ?? ""}
          onChange={pending ? undefined : (body) => model.edit({ body })}
          lines={4}
          name="away-body"
        />
        <AudienceLine chosen={draft.audience} set={(audience) => model.edit({ audience })} />
        <SettingNote>{draft.audience === "everyone" ? t("everyoneNote") : t("screenedInNote")}</SettingNote>
        <SettingLine
          label={t("pilesLabel")}
          narrow="under"
          describedBy={pilesNoteId}
          info={<Gloss text={t("never")} placement="chip" className="away-piles-hint" />}
        >
          <span className="away-piles">
            {model.piles.map((choice) => (
              <Button
                key={choice.pile}
                kind={choice.on ? "ink" : "two"}
                size="s"
                pressed={choice.on}
                disabled={pending || choice.fixed || choice.audienceLocked}
                onPress={() => model.edit({ piles: awayPilesAfter(model.piles, choice.pile, !choice.on) })}
              >
                {t(PILE_WORD[choice.word])}
              </Button>
            ))}
          </span>
        </SettingLine>
        {model.piles.some((c) => c.fixed) ? (
          <SettingNote>{`${t("pileOhbox")}: ${t("pileOhboxNote")}`}</SettingNote>
        ) : null}
        {model.piles.some((c) => c.audienceLocked) ? (
          <SettingNote>{`${t("pileScreener")}: ${t("pileScreenerNote")}`}</SettingNote>
        ) : null}
        <SettingNote id={pilesNoteId}>{t("pilesNote")}</SettingNote>
        <SettingLine label={t("untilLabel")} narrow="under">
          <Slot nameValue label={t("untilPick")} popup="dialog" expanded={endOpen} onPress={pick}>
            {model.endsSaid.draft ?? t("untilNone")}
          </Slot>
          {draft.endsAt === null ? null : (
            <Button kind="quiet" size="s" disabled={pending} onPress={() => model.edit({ endsAt: null })}>
              {t("untilClear")}
            </Button>
          )}
        </SettingLine>
        {saved.enabled && model.endsSaid.saved !== null ? (
          <SettingNote>
            {model.savedEnded
              ? t("untilPast", { date: model.endsSaid.saved })
              : t("untilOn", { date: model.endsSaid.saved })}
          </SettingNote>
        ) : null}
        <AwayRate throttle={draft.throttle} set={(throttle) => model.edit({ throttle })} />
        {whereAwayRuns(model.runsOn, t)}
        {discardEdit ? null : save}
        {outcome ? (
          <SettingNote warn={refusedOf(outcome)} afterAction={!discardEdit}>
            {outcomeSaid(outcome, saved.enabled, t, settings)}
          </SettingNote>
        ) : null}
      </div>
      <LeaveAsk model={model} />
    </SettingsSheet>
  );
}

/** Who gets a reply, one of two. */
function AudienceLine({
  chosen,
  set,
}: {
  readonly chosen: AwayAudience;
  readonly set: (next: AwayAudience) => void;
}) {
  const t = useText("away");
  return (
    <SettingLine label={t("audienceLabel")} narrow="under">
      <RadioLines
        kind="switch"
        label={t("audienceLabel")}
        value={chosen}
        onChange={set}
        options={AUDIENCES.map((audience) => ({
          value: audience,
          label: t(audience === "everyone" ? "everyone" : "screenedIn"),
        }))}
      />
    </SettingLine>
  );
}

/** Going away with an unsaved edit: save it first, drop it, or stay. */
function LeaveAsk({ model }: { readonly model: AwayModel }) {
  const t = useText("away");
  return (
    <Dialog
      open={model.leaving}
      onClose={() => model.keep()}
      title={t("leaveAsk")}
      hot
      confirm={{ label: t("save"), onPress: () => model.saveFirst() }}
      second={{ label: t("leaveDiscard"), onPress: () => model.discard() }}
      cancel={{ label: t("leaveKeep") }}
    />
  );
}

/** How often one person gets a reply: the rate's word opens its menu. */
function AwayRate({
  throttle,
  set,
}: {
  readonly throttle: AwayThrottle;
  readonly set: (next: AwayThrottle) => void;
}) {
  const t = useText("away");
  const [open, setOpen] = useState(false);
  const at = useRef<HTMLButtonElement | null>(null);
  return (
    <SettingLine label={t("throttleLabel")} narrow="under">
      <Slot nameValue ref={at} label={t("throttleLabel")} expanded={open} onPress={() => setOpen((o) => !o)}>
        {t(throttle)}
      </Slot>
      <Menu open={open} onClose={() => setOpen(false)} anchor={at} label={t("throttleLabel")} right>
        {THROTTLES.map((choice) => (
          <MenuItem
            key={choice}
            checked={throttle === choice}
            onPress={() => {
              setOpen(false);
              set(choice);
            }}
          >
            {t(choice)}
          </MenuItem>
        ))}
      </Menu>
    </SettingLine>
  );
}

/** What the last save said. Every refusal says which responder is stored. */
function outcomeSaid(outcome: AwayOutcome, storedOn: boolean, t: Text, settings: Text): string {
  switch (outcome.kind) {
    case "saved":
      return t("saved");
    case "asked":
      return t("asked");
    case "applied":
      return t("applied");
    case "changedElsewhere":
      return t("changedElsewhere");
    case "incomplete":
      return t("incomplete");
    case "expired":
      return t("untilExpired");
    case "failed":
      return storedOn ? t("failedStillOn") : t("failedStillOff");
    case "refused": {
      const unreadable = outcome.by.refusal !== "other";
      return outcome.by.holder
        ? settings(unreadable ? "screening.refusedUnreadable" : "screening.refusedOther", {
            name: outcome.by.holder,
          })
        : settings(unreadable ? "screening.refusedUnreadableUnknown" : "screening.refusedOtherUnknown");
    }
  }
}

function whereAwayRuns(runsOn: AwayModel["runsOn"], t: Text) {
  return runsOn === "thisComputer" ? (
    <SettingNote>{t("localNote")}</SettingNote>
  ) : runsOn === "thisPhone" ? (
    <SettingNote>{t("phoneNote")}</SettingNote>
  ) : typeof runsOn === "object" ? (
    <SettingNote>{t("hostNote", { host: runsOn.host })}</SettingNote>
  ) : null;
}
