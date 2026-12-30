import { useState } from "react";
import { dayStamp } from "@ohmail/app-logic/text/format";
import { AwayEndPicker } from "../away/AwayEndPicker.js";
import { awayPileChoices, AwayPane, type AwayModel, type AwayRules } from "../away/index.js";
import { useAwayControls } from "../away/use-away-controls.js";
import { useFrame } from "../../frame/index.js";
import type { HostWires, None } from "../../host/index.js";
import { useLocale } from "../../text/index.js";

type AwayTransport = Exclude<HostWires["away"], None>;

export interface AwaySettingsProps {
  wire: AwayTransport;
  runsOn: AwayModel["runsOn"];
  rules: AwayRules;
  piles: Parameters<typeof awayPileChoices>[0];
}

export function AwaySettings({ wire, runsOn, rules, piles }: AwaySettingsProps) {
  const { host } = useFrame();
  const owner = host.session.scope;
  const locale = useLocale();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { state, step, leave, save } = useAwayControls(
    owner === null ? null : wire,
    rules,
    host.device.address,
  );
  const { saved, draft } = state;
  const model: AwayModel = {
    state,
    piles: draft ? awayPileChoices(piles, draft, rules) : [],
    runsOn,
    endsSaid: {
      draft: draft?.endsAt ? dayStamp(draft.endsAt) : null,
      saved: saved?.endsAt ? dayStamp(saved.endsAt) : null,
    },
    savedEnded:
      saved !== null &&
      saved.enabled &&
      saved.endsAt !== null &&
      new Date(saved.endsAt).getTime() < Date.now(),
    ...leave,
    edit: (patch) => step({ kind: "edit", patch }),
    pickEnd: (at) => setAnchor((open) => (open ? null : at)),
    save,
  };
  return (
    <>
      <AwayPane model={model} rules={rules} />
      {anchor ? (
        <AwayEndPicker
          anchor={anchor}
          endsAt={draft?.endsAt ?? null}
          onPick={(endsAt) => step({ kind: "edit", patch: { endsAt } })}
          onClose={() => setAnchor(null)}
        />
      ) : null}
    </>
  );
}
