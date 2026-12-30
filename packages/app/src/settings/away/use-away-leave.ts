import type { HostAddress } from "../../host/device.js";
import { useDraftLeave } from "../../host/use-draft-leave.js";
import { awayEdited, refusedOf, type AwayRules, type AwayState } from "./model.js";

/** The route part of the Away model. The save only releases it when the stored responder confirms the draft. */
export function useAwayLeave(
  address: HostAddress,
  state: AwayState,
  rules: AwayRules,
  drop: () => void,
  save: () => void,
) {
  const dirty = awayEdited(state, rules);
  const refusal = refusedOf(state.outcome) ? state.outcome : null;
  const guard = useDraftLeave(
    dirty,
    (ask) => address.holdLeave(ask, "#/settings/away"),
    state.draft,
    refusal,
  );
  return { ...guard, discard: () => guard.discard(drop), saveFirst: () => guard.saveFirst(save) };
}
