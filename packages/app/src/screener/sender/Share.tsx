import type { ScreenerSenderDTO, ShareNotice as Notice } from "@ohmail/wire";
import { sharedFileService, type ScreenerView } from "@ohmail/app-logic/screener";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { Button } from "@ohmail/ui/base";
import { useText } from "../../text/index.js";
import "./share.css";

export function waitingShare(sender: ScreenerSenderDTO): Notice | undefined {
  if (sender.share) return sender.share;
  const letter = sender.held.find((item) => item.id === sender.id);
  const service = sharedFileService({
    from: sender.from,
    subject: letter?.subject ?? "",
    snippet: letter?.snippet,
  });
  return service ? { service } : undefined;
}

export function ShareNotice({ share }: { share: Notice }) {
  const t = useText("screener");
  const { address, service, written } = share;
  return (
    <p className="oh-text sc-share-notice">
      {address
        ? t(written ? "shareWritten" : "shareFrom", { service, address: displayAddress(address) })
        : t("shareUnconfirmed", { service })}
    </p>
  );
}

export function ShareChoices({ share, view }: { share: Notice; view: ScreenerView }) {
  const t = useText("screener");
  const { address, service, written } = share;
  return (
    <div className="sc-share-choices">
      <Button wrap kind={written ? "two" : "ink"} onPress={() => view.decide("ohbox", false, false)}>
        {t("shareOnce")}
      </Button>
      {address ? (
        <Button
          wrap
          kind={written ? "ink" : "two"}
          onPress={() => view.decide("ohbox", false, false, address)}
        >
          {t("shareAlways", { service, address: displayAddress(address) })}
        </Button>
      ) : null}
      <Button wrap kind="quiet" onPress={() => view.decide("screened", false, false)}>
        {t("shareScreenOut")}
      </Button>
      <Button wrap kind="quiet" onPress={() => view.decide("spam", false, false)}>
        {t("shareSpam")}
      </Button>
    </div>
  );
}
