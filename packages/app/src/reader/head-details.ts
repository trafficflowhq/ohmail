/** The Details disclosure's lines of a letter's head, whole: moved out so the head keeps its room. */
import type { EngineMessage } from "@ohmail/wire";
import type { RecipientRows } from "@ohmail/app-logic/text/format";
import { readerName as nameOf } from "./conversation-people.js";
import { whole } from "./head-names.js";
import type { Text } from "../text/index.js";

/* When, who, to whom with every address whole, and where it is: its place, and its mailbox where there are several. */
export function detailLines({
  message,
  bcc,
  location,
  mailbox,
  t,
  date,
}: {
  message: EngineMessage;
  bcc: RecipientRows["bcc"];
  location: string;
  mailbox: string | null;
  t: Text;
  date: string;
}) {
  const to = message.to ?? [];
  const cc = message.cc ?? [];
  const inFolder = mailbox ? t("detail.where", { place: location, mailbox }) : location;
  const [writer, own] = [nameOf(message.from), message.from.address];
  return [
    ...(date ? [{ term: t("sent"), value: date }] : []),
    message.authors
      ? { term: t("from"), value: message.authors.map(whole).join(", ") }
      : { term: t("from"), value: writer, note: writer === own ? undefined : own },
    ...(to.length > 0 ? [{ term: t("detail.to"), value: to.map(whole).join(", ") }] : []),
    ...(cc.length > 0 ? [{ term: t("detail.cc"), value: cc.map(whole).join(", ") }] : []),
    ...(bcc.length > 0 ? [{ term: t("detail.bcc"), value: bcc.map(whole).join(", ") }] : []),
    ...(message.physicalFolder ? [{ term: t("detail.in"), value: inFolder }] : []),
  ];
}
