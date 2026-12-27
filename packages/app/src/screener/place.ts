import { screenerPlaceWith } from "./registration.js";
import { ScreenerList } from "./ScreenerList.js";
import { ScreenerReading } from "./ScreenerReading.js";

export const screenerPlace = screenerPlaceWith(ScreenerList, ScreenerReading);
