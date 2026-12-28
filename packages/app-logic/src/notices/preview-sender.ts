/** The sender line a new-mail notice names itself by, in readable form. */
import type { EngineMessage } from "@ohmail/wire";
import { cleanNoticeText } from "@ohmail/client-engine";
import { displayAddressee, displayAddress } from "../text/idn.js";

/** The name when it shows something, else the address with its domain decoded. */
export function previewSender(from: NonNullable<EngineMessage["from"]>): string | null {
  return (
    cleanNoticeText(displayAddressee(from.name, from.address)) ??
    cleanNoticeText(displayAddress(from.address))
  );
}
