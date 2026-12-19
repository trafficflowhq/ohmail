import { markStartup } from "@ohmail/app-logic/session/ui-vitals";
import { RowPlaceMenu } from "../reader/actions/RowPlaceMenu.js";
/**
 * THE OHBOX'S LIST: its head, its own scroller with the three groups (Resurfaced, New, Earlier), the end of the
 * list, the way back to the top, and the selection's verbs at its foot. New and Earlier are a window over one index
 * space (the headings are items in it), so a list of thousands mounts only what is on screen.
 */
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useEngineOrNull, useLocalCopyPending, useMirrorReplacing } from "@ohmail/app-logic/engine/context";
import { useOhboxModel } from "@ohmail/app-logic/ohbox";
import { quickTerms, useQuickState } from "@ohmail/app-logic/lists/quick-find";
import { useFirstScreen } from "./first-screen.js";
import { useQuickElsewhere } from "@ohmail/app-logic/lists/quick-elsewhere";
import { JumpBack } from "@ohmail/ui/base";
import { ListTail, Sheet } from "@ohmail/ui/mail";
import { useListPosition } from "../frame/list-position.js";
import type { PaneProps } from "../frame/contract.js";
import { useMovingRows } from "../place-list/use-moving-rows.js";
import { QuickElsewhere, QuickNone } from "../place-list/QuickFind.js";
import { SelectionStatus } from "../place-list/SelectionFoot.js";
import { MailboxProfileOffer } from "../profile-import/ground.js";
import { useText } from "../text/index.js";
import { ListTouch } from "../touch/index.js";
import { useOhboxBeside } from "./beside.js";
import { OhboxEmpty } from "./OhboxEmpty.js";
import { OhboxGroup } from "./OhboxGroup.js";
import { OhboxHead } from "./OhboxHead.js";
import { OhboxSelection } from "./OhboxSelection.js";
import { SquaresRoomContext, useSquaresRoom } from "./squares-run.js";
import { OhboxStartupContext, SavedOhboxList, showJumpBack, type OhboxStartup } from "./SavedOhbox.js";
import { positionOf, useHandoff } from "./handoff.js";
import "./ohbox.css";

const rowVersion = (model: ReturnType<typeof useOhboxModel>) =>
  JSON.stringify([
    model.groupedResurfaced.map((row) => row.key),
    model.groupedNew.map((row) => row.key),
    model.groupedPrev.map((row) => row.key),
  ]);

/** A pane of the frame: it takes `PaneProps` only. What a shell stands over it or first in it is `beside`'s. */
export function OhboxList(props: PaneProps) {
  const startup = useContext(OhboxStartupContext);
  if (useLocalCopyPending() && !(startup?.mirror && startup.launch.saved)) return null;
  return <OhboxListContents {...props} />;
}

function useListPresentation() {
  const liveModel = useOhboxModel();
  const liveBeside = useOhboxBeside();
  const engine = useEngineOrNull();
  const replacing = useMirrorReplacing();
  const last = useRef({ engine, model: liveModel, beside: liveBeside });
  useLayoutEffect(() => {
    if (!replacing || last.current.engine !== engine) {
      last.current = { engine, model: liveModel, beside: liveBeside };
    }
  }, [engine, replacing, liveModel, liveBeside]);
  const held = replacing && last.current.engine === engine ? last.current : null;
  return { model: held?.model ?? liveModel, beside: held?.beside ?? liveBeside, replacing };
}

function useJumpBack(scroller: ReturnType<typeof useOhboxModel>["listScrollerRef"]): boolean {
  const [far, setFar] = useState(false);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const look = () => setFar(showJumpBack(el));
    look();
    el.addEventListener("scroll", look, { passive: true });
    return () => el.removeEventListener("scroll", look);
  }, [scroller]);
  return far;
}

function OhboxListContents({ plan }: PaneProps) {
  const presentation = useListPresentation();
  const startup = useContext(OhboxStartupContext);
  if (startup) return <OhboxHandoff plan={plan} {...presentation} startup={startup} />;
  if (presentation.replacing && presentation.model.all.length === 0) return null;
  return <OhboxPresentation plan={plan} {...presentation} />;
}

function OhboxHandoff({
  startup,
  ...presentation
}: Pick<PaneProps, "plan"> & ReturnType<typeof useListPresentation> & { startup: OhboxStartup }) {
  const t = useText("ohbox");
  const { model, replacing } = presentation;
  const { held, ready, restored, jumpWhileHeld } = useHandoff(startup, model, replacing);
  if (replacing && model.all.length === 0 && !held) return null;
  return (
    <OhboxPresentation
      {...presentation}
      preparing={Boolean(held && ready)}
      jumpWhileHeld={jumpWhileHeld}
      restored={restored}
      counts={startup.mirror || model.mayState}
      held={
        held && (
          <SavedOhboxList
            saved={held}
            phone={startup.mirror && presentation.plan.device === "phone"}
            title={t("title")}
            startup={startup}
            head={
              startup.released && (
                <OhboxHead
                  model={model}
                  beside={presentation.beside}
                  plan={presentation.plan}
                  onMarkAllRead={null}
                  elsewhere={0}
                />
              )
            }
          />
        )
      }
    />
  );
}

function OhboxPresentation({
  plan,
  model,
  beside,
  replacing,
  held,
  preparing = false,
  jumpWhileHeld,
  restored = false,
  counts = true,
}: Pick<PaneProps, "plan"> &
  ReturnType<typeof useListPresentation> & {
    held?: React.ReactNode;
    preparing?: boolean;
    jumpWhileHeld?: () => void;
    restored?: boolean;
    counts?: boolean;
  }) {
  const t = useText("ohbox");
  const scroller = model.listScrollerRef;
  const far = useJumpBack(scroller);
  useMovingRows(scroller, held ? "" : rowVersion(model));
  const returning = useListPosition({
    name: "ohbox",
    scroller,
    rowSelector: ".oh-row[data-id]",
    footerSelector: ".oh-listtail",
    ready: !held && !replacing && model.surface === "content" && model.navRows.length > 0,
    seek(id) {
      const index = positionOf(model, id) - model.groupedResurfaced.length;
      if (index < 0) return false;
      model.win.scrollTo(
        index < model.newCount ? model.newBase + index : model.prevBase + index - model.newCount,
      );
      return true;
    },
  });
  const room = useSquaresRoom(scroller);
  const elsewhere = useQuickElsewhere("ohbox");
  const coldPhone = plan.device === "phone" && !returning && !restored && !model.selected;
  const rows = <OhboxRows {...{ model, beside, replacing, counts, elsewhere, coldPhone }} />;
  const waiting = held && !preparing;
  // Compare the first printed live list across hosts, including a list still behind the saved viewport.
  const printed = !waiting && !replacing && (model.surface === "content" || model.surface === "empty");
  const handedOff = restored && !held;
  useLayoutEffect(() => {
    if (printed) markStartup("listCommitted");
    if (handedOff) markStartup("handoffDone");
  }, [printed, handedOff]);
  return (
    <div
      className="ob-list"
      data-preparing={preparing ? "" : undefined}
      data-restored-viewport={restored ? "" : undefined}
      inert={(replacing && !held) || undefined}
      onClickCapture={held ? undefined : model.pointer.onClickCapture}
    >
      {held ? <div className="ob-held">{held}</div> : null}
      {waiting ? null : <MailboxProfileOffer />}
      {waiting ? null : beside.over}
      {waiting ? null : (
        <OhboxHead
          model={model}
          beside={beside}
          plan={plan}
          onMarkAllRead={model.markAllRead}
          displayOnly={replacing}
          counts={counts}
          elsewhere={elsewhere.length}
        />
      )}
      {/* Focusable by the shell only (never a tab stop): where the keyboard stands when a verb left no row. */}
      <div
        className="ob-scroll"
        data-keep-row-date=""
        ref={scroller}
        hidden={waiting ? true : undefined}
        inert={held ? true : undefined}
        tabIndex={-1}
        data-phone={plan.device === "phone" ? "" : undefined}
      >
        {!waiting && (
          <ListTouch scroller={scroller} off={model.picked.size > 0} pull={beside.pull}>
            {beside.first}
            <SquaresRoomContext.Provider value={room}>
              {plan.device === "phone" ? (
                <Sheet kind="plain" phoneListPadding={model.picked.size > 0 ? "top" : "dock"}>
                  {rows}
                </Sheet>
              ) : (
                rows
              )}
            </SquaresRoomContext.Provider>
          </ListTouch>
        )}
      </div>
      {held && !jumpWhileHeld ? null : (
        <JumpBack
          label={t("end.top")}
          to="top"
          shown={Boolean(jumpWhileHeld) || far}
          lifted={model.picked.size > 0}
          onPress={() => {
            if (jumpWhileHeld) jumpWhileHeld();
            else if (scroller.current) scroller.current.scrollTop = 0;
          }}
        />
      )}
      {!held && !model.picked.size && model.selected ? (
        <RowPlaceMenu key={model.selected.id} letter={model.selected} scroller={scroller} />
      ) : null}
      {held ? null : <SelectionStatus count={model.pickedRowCount} />}
      {!held && model.picked.size > 0 ? (
        <OhboxSelection model={model} beside={beside} phone={plan.device === "phone"} />
      ) : null}
    </div>
  );
}

function OhboxRows({
  model,
  beside,
  replacing,
  counts,
  elsewhere,
  coldPhone,
}: ReturnType<typeof useListPresentation> & {
  counts: boolean;
  elsewhere: ReturnType<typeof useQuickElsewhere>;
  coldPhone: boolean;
}) {
  const t = useText("ohbox");
  const quick = quickTerms(useQuickState("ohbox").words).length > 0;
  const { end, below } = useFirstScreen(model, coldPhone);
  return (
    <>
      {model.groupedResurfaced.length > 0 ? (
        <OhboxGroup
          model={model}
          displayOnly={replacing}
          counts={counts}
          beside={beside}
          name={t("resurfacedGroup")}
          rows={model.groupedResurfaced}
          from={0}
          to={model.groupedResurfaced.length}
          heading
        />
      ) : null}
      <div aria-hidden data-window-top="" style={{ height: model.win.padTop }} />
      {model.newCount > 0 ? (
        <OhboxGroup
          model={model}
          displayOnly={replacing}
          counts={counts}
          beside={beside}
          name={t("newForYou")}
          rows={model.groupedNew}
          from={model.newFrom}
          to={Math.min(model.newTo, Math.max(0, end - model.newBase))}
          heading={model.showNewLabel}
          headingIndex={0}
          rowBase={model.newBase}
        />
      ) : null}
      {model.prevCount > 0 ? (
        <OhboxGroup
          model={model}
          displayOnly={replacing}
          counts={counts}
          beside={beside}
          name={t("previouslySeen")}
          rows={model.groupedPrev}
          from={model.prevFrom}
          to={Math.min(model.prevTo, Math.max(0, end - model.prevBase))}
          heading={model.showPrevLabel && end > model.prevLabelAt}
          headingIndex={model.prevLabelAt}
          rowBase={model.prevBase}
        />
      ) : null}
      {below > 0 ? <div aria-hidden style={{ height: below }} /> : null}
      <QuickNone place="ohbox" matched={model.navRows.length} />
      <QuickElsewhere place="ohbox" rest={elsewhere} />
      {model.all.length === 0 && !quick ? (
        <OhboxEmpty model={model} beside={beside} />
      ) : quick || !model.hasOlderHistory ? null : (
        <ListTail way={{ label: t("end.history"), onPress: beside.go.history }}>{t("end.older")}</ListTail>
      )}
    </>
  );
}
