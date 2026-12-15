/** The door of `action`: the letters a real sender needs the person to act on, a place of their own. */
export { needsActionExclusionOf } from "@trafficflow/core/mailbox-address";
export { actionOriginOf, actionView, type ActionOrigin, type ActionView } from "./engine.js";
export {
  useActionHolds,
  useActionIds,
  useActionLive,
  useActionReturns,
  useActionUnread,
  type ActionLiveOwn,
  type ActionReturns,
} from "./live.js";
export { ActionModelContext, useActionModel, type ActionModel } from "./model.js";
export {
  actionPresses,
  actionSettingsPresses,
  type ActionPresses,
  type ActionPressParts,
  type ActionPressWords,
  type ActionSettingsParts,
  type ActionSettingsPresses,
} from "./presses.js";
export { forgetActionSwitches, setActionSwitch, useActionExcluded, useActionSwitch } from "./switch.js";
export {
  isActionSettings,
  type ActionEdit,
  type ActionOutcome,
  type ActionReturned,
  type ActionSettings,
  type ActionWire,
} from "./wire.js";
