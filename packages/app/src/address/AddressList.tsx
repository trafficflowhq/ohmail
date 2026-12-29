/**
 * Everything from and to one address, with the place each letter is in on its row.
 */
import type { ReactNode } from "react";
import { useAddressModel, type AddressModel, type AddressSide } from "@ohmail/app-logic/address";
import { Button, Empty, FindField, Seg } from "@ohmail/ui/base";
import { ListHead, ListLine } from "@ohmail/ui/mail";
import type { PaneProps } from "../frame/contract.js";
import { LetterRows, ListColumn } from "../place-list/index.js";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { correspondentName } from "@ohmail/app-logic/text/format";
import { useText, type Text } from "../text/index.js";
import { addressEmpty } from "./empty-label.js";
import "../search/search.css";

export function AddressList({ plan }: PaneProps) {
  const model = useAddressModel();
  const t = useText("address");
  const search = useText("search");
  const sides: readonly AddressSide[] = ["all", "from", "to"];
  /* A name that draws nothing or only repeats the address, raw or decoded, is no name: show the address decoded. */
  const shown = displayAddress(model.address);
  const named = nameOf(model, shown);
  const titled = named || shown;
  const head = (
    <ListHead
      title={titled}
      wrapTitle
      meta={named === "" ? undefined : shown}
      aside={
        model.back === null ? null : (
          <Button kind="quiet" icon="x" label={model.back.label} onPress={model.back.run} />
        )
      }
      below={
        <div className="sr-below">
          <FindField
            label={search("aria")}
            placeholder={search("inTheirMail")}
            value={model.query}
            onChange={model.setQuery}
            clear={{ label: search("clear"), onPress: () => model.setQuery("") }}
          />
          <Seg
            label={t("side.label")}
            options={sides.map((value) => ({
              value,
              label: t(`sideCount.${value}`, { count: model.counts[value] }),
            }))}
            value={model.side}
            onChange={model.choose}
          />
        </div>
      }
    />
  );
  return (
    <ListColumn head={head} plan={plan} cursor={model.list.cursor}>
      {model.list.rows.length > 0 ? (
        <LetterRows
          verbs={model.list.verbs}
          label={t(`side.${model.side}`)}
          rows={model.list.rows}
          cursor={model.list.cursor}
          press={model.list.press}
          stamp={model.stamp}
          who={(m) => {
            if (m.from.address.trim().toLowerCase() !== model.address.trim().toLowerCase())
              return t("row.to", { name: titled });
            const decoded = displayAddress(m.from.address.trim());
            return nameOf(m.from, decoded) || decoded;
          }}
          where={model.placeOf}
          file={t("row.file")}
          spoken={(m) => (m.unread ? t("row.unread") : t("row.read"))}
        />
      ) : null}
      {model.empty ? <Empty announceLabel label={addressEmpty(model, t, search, true)} /> : null}
      {model.loading ? <Empty label={t("loading")} /> : null}
      <ArchiveScope model={model} t={t} />
    </ListColumn>
  );
}

/* The name once the heading and the rows read it: "" when it only repeats the address, raw or decoded. */
function nameOf(person: { name?: string | null; address: string }, decoded: string): string {
  const candidate = correspondentName(person);
  if (candidate === "") return "";
  const low = candidate.toLowerCase();
  return low === person.address.trim().toLowerCase() || low === decoded.toLowerCase() ? "" : candidate;
}

function ArchiveScope({ model, t }: { model: AddressModel; t: Text }) {
  const view = model.archive;
  if (!view) return null;
  const { archive } = view;
  const reading = view.indexing ? <ListLine busy>{t("archive.indexing")}</ListLine> : null;
  if (archive.state === "failed") {
    const offline = archive.errorClass.split(" ").includes("offline_read_only");
    return (
      <>
        {reading}
        <ListLine
          warn={offline}
          said
          act={offline ? undefined : { label: t("archive.retry"), onPress: archive.retry }}
        >
          {offline
            ? t.rich("archive.offline", {
                device: (name: ReactNode) => <strong style={{ fontWeight: 500 }}>{name}</strong>,
              })
            : t("archive.unanswered")}
        </ListLine>
      </>
    );
  }
  if (archive.state === "searching") {
    return (
      <>
        {reading}
        <ListLine busy>{t("archive.searching")}</ListLine>
      </>
    );
  }
  if (archive.state !== "ready") return reading;
  const senderOnly = view.coverage === "senders-only";
  if (senderOnly && model.side === "to")
    return (
      <>
        {reading}
        <ListLine fine>{t("archive.noRecipientsWhy")}</ListLine>
      </>
    );
  return (
    <>
      {reading}
      {senderOnly ? <ListLine fine>{t("archive.bySenderWhy")}</ListLine> : null}
      {archive.total > archive.items.length ? (
        <ListLine fine>
          {t(model.query.trim() ? "archive.filteredLimit" : "archive.shown", {
            shown: archive.items.length,
          })}
        </ListLine>
      ) : null}
      {archive.importing ? <ListLine fine>{t("archive.importing")}</ListLine> : null}
    </>
  );
}
