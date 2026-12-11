import { suggestVia } from "@ohmail/app-logic/screener";
import type { ScreenerSuggestWire, ScreenerWirePage } from "../../webapp/app/api-client.js";
import { ACCOUNT_ACCESS_PATH, bridgeAvailable, bridgeFetch } from "./bridge-fetch.js";

export { SUGGEST_ROUTES } from "@ohmail/app-logic/screener";

type SharedWire = ReturnType<typeof suggestVia>;

/** The hosted bridge answers in the same shape as the web client. */
export const cloudSuggestWire = suggestVia(bridgeFetch, bridgeAvailable, ACCOUNT_ACCESS_PATH) satisfies {
  list(...args: Parameters<SharedWire["list"]>): Promise<ScreenerWirePage>;
  suggest(...args: Parameters<SharedWire["suggest"]>): Promise<ScreenerSuggestWire>;
};
