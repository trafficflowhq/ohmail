/** Settings › Screener. A shell builds the model from its wires; {@link screenerOffers} says which parts it may hold. */
import { lazyView } from "../../frame/lazy-view.js";
export const ScreenerPane = lazyView(() =>
  import("./ScreenerPane.js").then((m) => ({ default: m.ScreenerPane })),
);
export { UnsubscribeSwitch } from "./SuggestSheet.js";
export {
  screenerHasAny,
  screenerOffers,
  windowRungs,
  type FiledLetter,
  type ScreenerAct,
  type ScreenerFiled,
  type ScreenerModel,
  type ScreenerNeedsAction,
  type ScreenerOffers,
  type ScreenerOhbox,
  type ScreenerOwnSuggest,
  type ScreenerReview,
  type ScreenerSuggest,
  type ScreenerUnsubscribe,
  type ScreenerWindow,
  type TravelledNote,
} from "./model.js";
export { SCREENER_NAMESPACE } from "./namespace.js";
export { screenerStates, type ScreenerPaneState, type ScreenerStateWords } from "./states.js";

export { useFiledLetters } from "./use-filed-letters.js";
