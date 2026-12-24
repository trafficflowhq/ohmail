/**
 * THE QUEUE'S TOOLS, over Waiting: the filter (the groups the suggestions make, each with its count, the whole queue
 * first), Suggest (where the shell hands a run: the price before the spend, nothing bought before the confirm), and
 * Apply, which files every sender with a suggestion into the proposed pile.
 */
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  PILE_KEY,
  refused,
  type DecisionDestination,
  type ScreenerFilterId,
  type ScreenerView,
} from "@ohmail/app-logic/screener";
import { suggestMenuStandingKey } from "@ohmail/app-logic/screener/no-suggestion";
import { Button, Menu, MenuItem, MenuRule, Seg } from "@ohmail/ui/base";
import { GroupHeading } from "@ohmail/ui/mail";
import { NONE } from "../../host/index.js";
import { useText, type Text } from "../../text/index.js";
import { ListMenu, type ListMenuItem } from "../../place-list/ListMenu.js";
import { useNoAdvice, type useScreener, useScreenerBeside } from "../contract.js";
import type { ScreenerSuggest } from "../ports.js";

function ScreeningProgress({ label, done, total }: { label: string; done: number; total: number }) {
  return (
    <div className="sc-progress">
      <span role="status">{label}</span>
      {total > 0 ? (
        <progress className="sc-progress-track" aria-hidden="true" value={done} max={total} />
      ) : null}
    </div>
  );
}

const filterWord = (t: Text, id: ScreenerFilterId): string =>
  id === "none" ? t("filterNone") : t(PILE_KEY[id as DecisionDestination]);

function Filter({
  view,
  open,
  onOpen,
}: {
  view: ScreenerView;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  const t = useText("screener");
  const at = useRef<HTMLDivElement | null>(null);
  const { counts, active, choices, choose } = view.filter;
  const all = choices.reduce((n, id) => n + counts[id], 0);
  return (
    <div className="sc-tool-heading" ref={at}>
      <GroupHeading
        opensMenu
        flushEnd
        hot
        count={String(active === null ? all : counts[active])}
        onPress={() => onOpen(!open)}
      >
        {active === null ? t("filterAll") : filterWord(t, active)}
      </GroupHeading>
      <Menu
        open={open}
        onClose={() => onOpen(false)}
        anchor={at}
        label={t("filterAria")}
        title={t("place.show")}
      >
        <MenuItem
          checked={active === null}
          note={String(all)}
          onPress={() => {
            choose(null);
            onOpen(false);
          }}
        >
          {t("filterAll")}
        </MenuItem>
        {choices.map((id) => (
          <MenuItem
            key={id}
            checked={active === id}
            note={String(counts[id])}
            onPress={() => {
              choose(id);
              onOpen(false);
            }}
          >
            {filterWord(t, id)}
          </MenuItem>
        ))}
      </Menu>
    </div>
  );
}

function Suggest({
  suggest,
  touch,
  listAnchor,
  again,
  fromList,
  start,
}: {
  suggest: ScreenerSuggest;
  touch: boolean;
  listAnchor: RefObject<HTMLButtonElement | null>;
  again: boolean;
  fromList: boolean;
  start: (again: boolean, fromList?: boolean) => void;
}) {
  const t = useText("screener");
  const button = useRef<HTMLButtonElement | null>(null);
  const reaskContent = useRef<HTMLDivElement | null>(null);
  const wasOpen = useRef(false);
  const { standing, subscriptionPane } = useNoAdvice();
  const c = suggest.control;
  const runningFirst = c.phase === "running" && c.progress !== null && !again;
  const open = !c.disabled && c.phase !== "closed" && !runningFirst;
  useLayoutEffect(() => {
    if (runningFirst && wasOpen.current) listAnchor.current?.focus({ preventScroll: true });
    wasOpen.current = open;
  }, [listAnchor, open, runningFirst]);
  const first = c.available > 0;
  if (!open && !first && c.resuggestable === 0) return null;
  const inline = !touch && first && !runningFirst;
  return (
    <>
      {inline ? (
        <Button
          kind="quiet"
          size="s"
          opens="menu"
          expanded={!c.disabled && open}
          disabled={c.disabled || c.phase === "running"}
          ref={button}
          onPress={open && !fromList ? c.cancel : () => start(false)}
        >
          {t("suggest.open")}
        </Button>
      ) : null}
      <div className="sc-suggest-menu">
        <Menu
          open={open}
          onClose={c.cancel}
          anchor={inline && !fromList ? button : listAnchor}
          right
          label={again ? t("suggest.ariaAgain") : t("suggest.aria")}
          kind="ask"
          fitContent
          fit="whole"
          initialFocus={again ? reaskContent : undefined}
          title={again ? t("suggest.labelAgain") : t("suggest.label")}
        >
          <SuggestMenuContent
            suggest={suggest}
            again={again}
            contentRef={reaskContent}
            standingLine={suggestMenuStandingKey(standing, subscriptionPane)}
          />
          {!again && c.phase === "ready" && c.resuggestable > 0 ? (
            <>
              <MenuRule />
              <div className="sc-suggest-actions">
                <Button kind="quiet" size="s" onPress={() => start(true, fromList)}>
                  {t("suggest.again")}
                </Button>
              </div>
            </>
          ) : null}
        </Menu>
      </div>
    </>
  );
}

function SuggestMenuContent({
  suggest,
  again,
  contentRef,
  standingLine,
}: {
  suggest: ScreenerSuggest;
  again: boolean;
  contentRef: RefObject<HTMLDivElement | null>;
  standingLine: string | null;
}) {
  const t = useText("screener");
  const c = suggest.control;
  const open = !c.disabled && c.phase !== "closed";
  const emptyAgain = again && c.phase === "ready" && c.quote?.senders === 0;
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (again && open && content && content.ownerDocument.activeElement === content.ownerDocument.body) {
      content.focus({ preventScroll: true });
    }
  }, [again, open, c.phase, emptyAgain, contentRef]);
  // While the whole queue is still being read for its price, the set is the queue waiting here.
  const unread = c.quote === null && c.size === 0 && c.available > 0;
  const n = c.quote?.senders ?? (unread ? c.available : c.size);
  const all = unread || c.size === c.pool;
  const count = n > 1 && all ? "all" : n > 1 && n === c.size ? "first" : "count";
  const showSizes = c.sizes.length > 1 && (!emptyAgain || c.size < c.pool);
  const price =
    c.phase === "ready" && c.quote && !emptyAgain
      ? suggest.priced
        ? t("suggest.credits", { credits: c.quote.credits })
        : again
          ? null
          : t("suggest.priceUnmetered", { senders: c.quote.senders })
      : null;
  const noControls = c.phase === "running" || (emptyAgain && !showSizes);
  const creditRefusal = useText("aiRefusal")("insufficientCredits");
  const notice =
    standingLine !== null && (c.notice === null || c.notice === creditRefusal) ? t(standingLine) : c.notice;
  return (
    <div className="sc-suggest-content" ref={contentRef} tabIndex={again ? (noControls ? 0 : -1) : undefined}>
      {c.phase === "pricing" ? (
        <p className="oh-text sc-suggest-copy" role="status" aria-busy="true">
          {t("suggest.pricing")}
        </p>
      ) : null}
      {c.phase === "running" ? (
        c.progress === null ? (
          <p className="oh-text sc-suggest-copy" role="status" aria-busy="true">
            {t("suggest.running")}
          </p>
        ) : (
          <ScreeningProgress label={t("suggest.progress", c.progress)} {...c.progress} />
        )
      ) : (
        <>
          {showSizes ? (
            <div className="sc-suggest-size">
              <Seg
                label={again ? t("suggest.ariaAgain") : t("suggest.aria")}
                value={String(c.size)}
                options={c.sizes.map((size) => ({
                  value: String(size),
                  label: size === c.pool ? t("suggest.sizeAll", { count: c.pool }) : String(size),
                }))}
                onChange={(size) => c.choose(Number(size))}
              />
            </div>
          ) : null}
          {price ? <p className="oh-text sc-suggest-copy">{price}</p> : null}
          <div className="sc-suggest-actions">
            {!again || (c.phase === "ready" && c.quote !== null && !emptyAgain) ? (
              <Button
                kind="ink"
                size="s"
                disabled={c.phase !== "ready" || c.quote === null || c.quote.senders === 0}
                onPress={c.confirm}
              >
                {t(again ? "suggest.confirmAgain" : "suggest.confirm", { n, count })}
              </Button>
            ) : null}
            {!emptyAgain ? (
              <Button kind="quiet" size="s" onPress={c.cancel}>
                {t("suggest.cancel")}
              </Button>
            ) : null}
          </div>
          {notice ? (
            <p className="oh-text sc-suggest-copy" role="status">
              {notice}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

export function Tools({
  model,
  view,
  touch,
  junkCount,
}: {
  model: ReturnType<typeof useScreener>;
  view: ScreenerView;
  touch?: boolean;
  junkCount?: number | null;
}) {
  const t = useText("screener");
  const { suggest, ownSuggest, facts } = useScreenerBeside();
  const listAnchor = useRef<HTMLButtonElement>(null);
  const [suggestionMenu, setSuggestionMenu] = useState({ again: false, fromList: false });
  const { applying } = model;
  const waiting = view.segment === "waiting";
  const count = waiting ? model.waitingCount : (junkCount ?? view.rows.length);
  const counted = waiting
    ? model.queueSettled
    : junkCount !== undefined
      ? junkCount !== null
      : model.queueSettled && !facts.owed && model.copyBehind !== true;
  const may = !refused(model.role);
  const control = waiting && ownSuggest == null && suggest !== NONE ? suggest.control : null;
  const suggesting = !suggestionMenu.again && control?.phase === "running" ? control.progress : null;
  const start = (again: boolean, fromList = false) => {
    setSuggestionMenu({ again, fromList });
    if (again) control?.openAgain();
    else control?.open();
  };
  const retry = control?.openRetry;
  const canRetry = (control?.retryable ?? 0) > 0 && retry !== undefined;
  const first = control !== null && control.available > 0;
  const reask = control !== null && control.resuggestable > 0;
  const items: ListMenuItem[] = [];
  if (control && (first || reask)) {
    const label = t(first ? "suggest.open" : "suggest.again");
    items.push({
      label,
      spoken: label,
      note: String(first ? control.available : control.resuggestable),
      disabled: control.disabled || control.phase === "running",
      onPress: () => start(!first, true),
      apart: true,
    });
  }
  if (canRetry) {
    const label = t("suggest.retry");
    items.push({
      label,
      spoken: label,
      disabled: control?.disabled || control?.phase === "running",
      onPress: () => {
        setSuggestionMenu({ again: false, fromList: true });
        retry();
      },
    });
  }
  if (waiting && (view.bulk.spamAllCount ?? count) > 0 && may)
    items.push({
      label: t("markAllSpam"),
      spoken: t("markAllSpam"),
      note: String(view.bulk.spamAllCount ?? count),
      onPress: view.askAllSpam,
      apart: items.length === 0,
    });
  const available = waiting && may ? view.bulk.suggestedCount : 0;
  const [lastAvailable, setLastAvailable] = useState(available);
  // Keep the same button and label while each decision takes a suggestion out of the list.
  if (applying === null && available !== lastAvailable) setLastAvailable(available);
  const applyCount = applying === null ? available : lastAvailable;
  const own = waiting ? (ownSuggest ?? null) : null;
  const hasFilter = waiting && view.filter.choices.length > 0;
  const heading = t(waiting ? "filterAll" : view.segment === "screened" ? "segScreened" : "segSpam");
  const head = (
    <div
      className="sc-tools"
      role={waiting ? "group" : undefined}
      aria-label={waiting ? t("bulkAria") : undefined}
    >
      {hasFilter ? (
        <Filter view={view} open={view.shown === "filter"} onOpen={(o) => view.show(o ? "filter" : null)} />
      ) : (
        <div className="sc-tool-heading">
          <GroupHeading flushEnd hot={waiting} count={counted ? String(count) : undefined}>
            {heading}
          </GroupHeading>
        </div>
      )}
      {waiting && own === null && suggest !== NONE ? (
        <Suggest
          suggest={suggest}
          touch={touch === true}
          listAnchor={listAnchor}
          {...suggestionMenu}
          start={start}
        />
      ) : null}
      {suggesting ? <ScreeningProgress label={t("suggest.progress", suggesting)} {...suggesting} /> : null}
      {waiting && may && applyCount > 0 ? (
        <Button
          kind="two"
          size="s"
          keyHint="⇧A"
          shortcut="Shift+A"
          disabled={applying !== null}
          onPress={view.askApplySuggestions}
        >
          {t("applyAll", { count: applyCount })}
        </Button>
      ) : null}
      <ListMenu label={t("place.listMenu")} size="s" items={items} mail anchorRef={listAnchor} />
    </div>
  );
  return <OwnLine own={own}>{head}</OwnLine>;
}

/** The computer's own model asks on a line of its own, under the head and clear of its count. */
function OwnLine({ own, children }: { own: ReactNode; children: ReactNode }) {
  return (
    <>
      {children}
      {own === null ? null : <div className="sc-own-suggest">{own}</div>}
    </>
  );
}
