import { GroupHeading, Row as MailRow } from "@ohmail/ui/mail";
import { useText } from "../text/index.js";
import { useGroundPiles, usePileCount } from "@ohmail/app-logic/piles";
import { usePresented, usePresentedMirror } from "@ohmail/app-logic/reading";
import { useDayClock } from "@ohmail/app-logic/session/day-clock";
import { displayTime } from "@ohmail/app-logic/text/format";
import { displayAddressee, displayAddress } from "@ohmail/app-logic/text/idn";
import type { EngineMessage } from "@ohmail/wire";
import { ReadState } from "../text/ReadState.js";
import { useFrame } from "../frame/commands.js";

export function AnswerLaterGroup({ zone }: { zone: string }) {
  return usePresentedMirror() === null ? null : <AnswerLaterRows zone={zone} />;
}

function AnswerLaterRows({ zone }: { zone: string }) {
  const t = useText("agenda");
  const { commands } = useFrame();
  const mirror = usePresented();
  const count = usePileCount("later");
  const now = useDayClock(null, zone);
  const letters = useGroundPiles().replyLater.flatMap(({ messageId }) => {
    const message = messageId ? mirror.get<EngineMessage>("message", messageId) : undefined;
    return message ?? [];
  });
  return letters.length ? (
    <section aria-label={t("answerLater")}>
      <GroupHeading count={count ? t("count", { count: letters.length }) : undefined}>
        {t("answerLater")}
      </GroupHeading>
      <div className="cal-ag-rows" role="list">
        {letters.map((message) => {
          const name = displayAddressee(message.from.name?.trim(), message.from.address);
          const address = displayAddress(message.from.address);
          return (
            <div key={message.id} role="listitem">
              <MailRow
                messageId={message.id}
                who={name}
                people={[{ name, address: message.from.address }]}
                peopleLabel={address && address !== name ? address : undefined}
                subject={message.subject}
                when={displayTime(message, now) || undefined}
                unread={message.unread}
                squares={<ReadState unread={message.unread} />}
                onOpen={() => commands.go({ place: "later", open: message.id }, { entered: true })}
              />
            </div>
          );
        })}
      </div>
    </section>
  ) : null;
}
