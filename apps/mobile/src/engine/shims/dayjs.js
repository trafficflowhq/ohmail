/**
 * THE DATE LIBRARY, REFUSED — required at load by `launder`, whose link check is the one function
 * sanitize-html takes from it. Its date and time cleaners are the only ones that would call this.
 */
"use strict";

module.exports = function dayjs() {
  throw new Error("cleaning a date is not available in this app's mail engine");
};
