import { useContext } from "react";
import type { EngineMessage } from "@ohmail/wire";
import { FrameContext } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useOwnAddresses } from "../frame/room.js";
import { useOpenCard } from "../reader/contact/Contact.js";
import { Contact } from "../reader/contact/Screening.js";

export function useRowContact() {
  const [person, show, close] = useOpenCard();
  const host = useContext(FrameContext)?.api.host;
  const reader = host?.features.reader;
  const own = useOwnAddresses();
  const screen = (m: EngineMessage) => {
    const { address, name } = m.from;
    if (
      !address?.trim() ||
      !reader ||
      reader === NONE ||
      (!reader.Screening && host?.features.places.screener === NONE) ||
      own.some((mine) => mine.trim().toLowerCase() === address.trim().toLowerCase())
    )
      return undefined;
    return (anchor: HTMLElement) =>
      show({
        name: name?.trim() ? name : address,
        address,
        displayName: name,
        messageId: m.id,
        slot: `${m.id} from`,
        anchor,
        onSender: true,
        direct: true,
      });
  };
  return {
    screen,
    card: person?.anchor.isConnected ? <Contact person={person} onClose={close} /> : null,
  };
}

export type RowContact = ReturnType<typeof useRowContact>;
