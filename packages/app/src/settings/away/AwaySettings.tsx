import { useState } from "react";
import {
  AWAY_ANSWERABLE_PILES,
  AWAY_PILE_VIEW,
  AWAY_PILES_DEFAULT,
  awayEffectivePiles,
  type AwayPile,
} from "@ohmail/app-logic/away";
import { dayStamp } from "@ohmail/app-logic/text/format";
import { AwayEndPicker } from "./AwayEndPicker.js";
import { AwayPane } from "./AwayPane.js";
import { awayPileChoices, type AwayModel, type AwayRules } from "./model.js";
import { useAwaySchedule } from "./schedule.js";
import { useAwayControls } from "./use-away-controls.js";
import { useFrame } from "../../frame/index.js";
import { NONE } from "../../host/index.js";
import { useLocale, useTimeZone } from "../../text/index.js";

const AWAY_RULES: AwayRules = {
  defaults: AWAY_PILES_DEFAULT,
  effective: (piles, audience) => awayEffectivePiles(piles as readonly AwayPile[], audience),
};

/** The frame remounts this pane when the signed-in account changes. */
export function AwaySettings() {
  return <AwayConfiguration />;
}

export function PhoneAwaySettings() {
  return <AwayConfiguration phone />;
}

function AwayConfiguration({ phone = false }: { phone?: boolean }) {
  const { host, plan } = useFrame();
  const wire = host.wires.away;
  const runsOn = host.capabilities.awayRunsOn;
  const locale = useLocale();
  const zone = useTimeZone();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { state, step, leave, drop, save } = useAwayControls(
    wire === NONE ? null : wire,
    AWAY_RULES,
    host.device.address,
  );
  const { saved, draft } = state;
  const { ended } = useAwaySchedule(saved);
  if (wire === NONE || runsOn === NONE) return null;
  const model: AwayModel = {
    state,
    piles: draft
      ? awayPileChoices(
          AWAY_ANSWERABLE_PILES.map((pile) => ({ pile, word: AWAY_PILE_VIEW[pile] })),
          draft,
          AWAY_RULES,
        )
      : [],
    runsOn,
    endsSaid: {
      draft: draft?.endsAt ? dayStamp(draft.endsAt, locale, zone) : null,
      saved: saved?.endsAt ? dayStamp(saved.endsAt, locale, zone) : null,
    },
    savedEnded: ended,
    ...leave,
    edit: (patch) => step({ kind: "edit", patch }),
    pickEnd: (at) => setAnchor((open) => (open ? null : at)),
    save,
  };
  return (
    <>
      <AwayPane
        model={model}
        rules={AWAY_RULES}
        endOpen={Boolean(anchor)}
        discardEdit={phone || plan.device === "phone" ? drop : undefined}
      />
      {anchor ? (
        <AwayEndPicker
          anchor={anchor}
          endsAt={draft?.endsAt ?? null}
          zone={zone}
          onPick={(endsAt) => step({ kind: "edit", patch: { endsAt } })}
          onClose={() => setAnchor(null)}
        />
      ) : null}
    </>
  );
}
