import { exchange_request } from "./providers.js";
import type { Fixture } from "./types.js";

/** The changed Teams request in the shape used by Exchange: a later sequence, the same Windows zone, and the provider's extra properties. */
export const changedTeamsRequest: Fixture = {
  name: "exchange/changed-teams-request",
  lines: exchange_request.lines.flatMap((line) => {
    if (line === "SUMMARY;LANGUAGE=en-US:Catalogue page order")
      return "SUMMARY;LANGUAGE=en-US:Changed Teams meeting";
    if (line === "DTSTART;TZID=W. Europe Standard Time:20261126T140000")
      return "DTSTART;TZID=W. Europe Standard Time:20261211T110000";
    if (line === "DTEND;TZID=W. Europe Standard Time:20261126T150000")
      return "DTEND;TZID=W. Europe Standard Time:20261211T120000";
    if (line === "LOCATION;LANGUAGE=en-US:Meeting room 2") return "LOCATION:Microsoft Teams";
    if (line.startsWith("DESCRIPTION;LANGUAGE=")) {
      return [
        "DESCRIPTION:Please join the scheduled Teams meeting.",
        ...Array(16).fill(" Join using the meeting details in this invitation."),
      ];
    }
    if (line.startsWith("\te bring the proofs")) return [];
    if (line === "SEQUENCE:0" || line === "X-MICROSOFT-CDO-APPT-SEQUENCE:0") return line.replace(":0", ":1");
    return line;
  }),
};
