/**
 * THE OHBOX'S VERBS OVER ITS PICKED ROWS: Later, Read, Unread, Park, Resurface, Tag, Move, Screening, and Delete behind
 * More. Move, Screening and Delete ask first; which question stands is the model's (`pickPanel`), so the keys m, s and
 * d open the same ones and Escape closes them.
 */
import { useRef } from "react";
import { useModGlyph } from "@ohmail/app-logic/keys";
import type { OhboxListModel } from "@ohmail/app-logic/ohbox";
import { DeleteAsk, LettersActions, useMailVerb } from "../place-list/MailSelectionFoot.js";
import { useText } from "../text/index.js";
import type { OhboxBeside } from "./beside.js";
import { OhboxMoveAsk } from "./OhboxMoveAsk.js";
import { useSelectionVerbs, selectionHint } from "./selection-verbs.js";

export function OhboxSelection({
  model,
  beside,
  phone,
}: {
  model: OhboxListModel;
  beside: OhboxBeside;
  phone: boolean;
}) {
  const t = useText("ohbox");
  const mod = useModGlyph();
  const foot = useRef<HTMLDivElement>(null);
  const verb = useMailVerb();
  return (
    <LettersActions
      selection={{ ids: model.pickedIds, count: model.pickedRowCount, clear: model.clearPicked }}
      conversations={() =>
        model.navRows
          .filter(({ members }) => members.length > 1 && members.every(({ id }) => model.picked.has(id)))
          .map(({ face }) => face.id)
      }
      pending={model.pickedReplyCopyPending}
      resurface={(resurfaceAt) => model.runBulk("resurface", { resurfaceAt })}
      verbs={useSelectionVerbs(model, t, mod)}
      behind={[verb("delete", model.requestDeletePicked, selectionHint(model, t("keySelDeleteAsk"), mod))]}
      keysShown={beside.keysShown}
      foot={foot}
    >
      <OhboxMoveAsk model={model} foot={foot} phone={phone} />
      <DeleteAsk
        count={model.pickedIds.length}
        phone={phone}
        open={model.pickPanel?.kind === "delete"}
        onClose={() => model.setPickPanel(null)}
        anchor={foot}
        onYes={model.confirmDeletePicked}
      />
    </LettersActions>
  );
}
