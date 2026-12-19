import type { MirrorLaunch } from "./mirror-start.js";
import { useContext, useSyncExternalStore } from "react";
import { quickTerms, useQuickState } from "@ohmail/app-logic/lists/quick-find";
import { Tag } from "@ohmail/ui/base";
import { useEngineOrNull } from "@ohmail/app-logic/engine/context";
import type { useOhboxModel } from "@ohmail/app-logic/ohbox";
import type { EngineMessage } from "@ohmail/wire";
import { CheckingSavedList } from "@ohmail/app-logic/session";
import { markStartup } from "@ohmail/app-logic/session/ui-vitals";
import { createContext, type ReactNode, useEffect, useLayoutEffect, useMemo, useState, useRef } from "react";
import { GroupHeading, ListHead, Row, Rows, Sheet, ReadSquares } from "@ohmail/ui/mail";

import type { SavedOhbox, RowDetails } from "./saved-record.js";
export {
  acceptsSavedOhbox,
  refreshSavedDates,
  type SavedOhbox,
  type SavedOhboxRow,
  type RowDetails,
} from "./saved-record.js";

export interface OhboxStartup {
  mirror?: true;
  details?: Map<string, RowDetails>;
  released?(): void;
  launch: { saved: SavedOhbox | null; pressed: string | null };
  save(value: SavedOhbox | null, leave?: boolean): void;
  onLeave?(save: () => void): () => void;
}

export const OhboxStartupContext = createContext<OhboxStartup | null>(null);

const emptyLaunch = () => null;
const noLaunch = () => () => {};
export function MirrorViewport({ source, children }: { source: MirrorLaunch | null; children: ReactNode }) {
  const startup = useSyncExternalStore(
    source?.subscribe ?? noLaunch,
    source?.current ?? emptyLaunch,
    emptyLaunch,
  );
  const [released, setReleased] = useState<OhboxStartup | null>(null);
  const value = useMemo(
    () =>
      startup && {
        ...startup,
        released: () => {
          startup.launch.saved = null;
          startup.launch.pressed = null;
          setReleased(startup);
        },
      },
    [startup],
  );
  return (
    <CheckingSavedList.Provider value={!!startup?.launch.saved && released !== startup}>
      <OhboxStartupContext.Provider value={value}>{children}</OhboxStartupContext.Provider>
    </CheckingSavedList.Provider>
  );
}

/** A previous viewport speaks for itself. An open is just an intent until the current list names the row. */
export function SavedOhboxList({
  saved,
  title,
  startup,
  head,
  phone,
}: {
  saved: SavedOhbox;
  title: string;
  startup: OhboxStartup;
  head?: ReactNode;
  phone?: boolean;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => requestAnimationFrame(() => markStartup("savedListPainted")));
    }
    if (saved.atTop) return;
    const el = scroller.current;
    const anchor =
      el &&
      Array.from(el.querySelectorAll<HTMLElement>(".oh-row[data-id]")).find(
        (row) => row.dataset.id === saved.anchor.id,
      );
    if (el && anchor)
      el.scrollTop =
        anchor.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.anchor.offset;
  }, [saved]);
  // The recorded space already includes the phone sheet's top and dock padding.
  const rows = (
    <>
      {saved.top ? <div aria-hidden style={{ height: saved.top }} /> : null}
      {saved.groups.map(({ label, heading, rows, hot, count }, index) => (
        <div key={index}>
          {heading !== false ? (
            <div className="ob-heading">
              <GroupHeading hot={startup.mirror && hot} count={startup.mirror ? count : undefined}>
                {label}
              </GroupHeading>
            </div>
          ) : null}
          <Rows label={label} many>
            {rows.map((row) => (
              <div key={row.id} data-saved-row="">
                <Row
                  messageId={row.id}
                  who={row.who}
                  address={startup.mirror ? row.address : undefined}
                  subject={row.subject}
                  preview={row.preview}
                  when={row.when}
                  unread={row.unread}
                  people={
                    (startup.mirror && row.people) || [
                      { name: row.who, address: startup.mirror ? (row.address ?? "") : "" },
                    ]
                  }
                  {...(startup.mirror && {
                    peopleMore: row.peopleMore,
                    mailbox: row.mailbox,
                    senderCheck: row.senderCheck,
                    file: row.file,
                    tag: row.tag && <Tag hue={row.tag.hue}>{row.tag.name}</Tag>,
                    squaresBelow: row.squaresBelow,
                    squares: row.squares && (
                      <ReadSquares
                        squares={row.squares}
                        label={row.squaresLabel ?? ""}
                        run={row.run}
                        here={row.here}
                        axis="row"
                      />
                    ),
                  })}
                  mark={{ id: row.id }}
                  listing={{ name: `${row.who}: ${row.subject}`, selected: false }}
                  onOpen={() => {
                    startup.launch.pressed = row.id;
                  }}
                />
              </div>
            ))}
          </Rows>
        </div>
      ))}
      {saved.bottom ? <div aria-hidden style={{ height: saved.bottom }} /> : null}
    </>
  );
  return (
    <div className="ob-list" data-saved-list="">
      {head ?? <ListHead title={title} />}
      <div
        className="ob-scroll"
        data-keep-row-date=""
        data-phone={phone ? "" : undefined}
        ref={scroller}
        onScroll={(event) => {
          // The space before the overscan represents unmounted rows.
          if (startup.mirror && saved.top && event.currentTarget.scrollTop < saved.top)
            event.currentTarget.scrollTop = saved.top;
          const anchor = visibleAnchor(event.currentTarget);
          if (anchor) {
            saved.anchor = anchor;
            saved.atTop = event.currentTarget.scrollTop === 0 ? true : undefined;
          }
        }}
      >
        {phone ? <Sheet kind="plain">{rows}</Sheet> : rows}
      </div>
    </div>
  );
}

function visibleAnchor(scroller: HTMLDivElement): SavedOhbox["anchor"] | null {
  const top = scroller.getBoundingClientRect().top;
  const row = Array.from(scroller.querySelectorAll<HTMLElement>(".oh-row[data-id]")).find(
    (node) => node.getBoundingClientRect().bottom > top,
  );
  return row?.dataset.id ? { id: row.dataset.id, offset: row.getBoundingClientRect().top - top } : null;
}

/** The way back stands once the list is this far from its top, or half a screen where that is more. */
export function showJumpBack(scroller: HTMLDivElement): boolean {
  return scroller.scrollTop > Math.max(240, scroller.clientHeight / 2);
}

/** Copy only the painted viewport and its overscan. No letter body or attachment metadata enters this record. */
export function takeSavedOhbox(
  scroller: HTMLDivElement,
  instant?: (id: string) => number | undefined,
  details?: Map<string, RowDetails>,
): SavedOhbox | null {
  const anchor = visibleAnchor(scroller);
  if (!anchor) return null;
  const top = scroller.getBoundingClientRect().top;
  const groups: SavedOhbox["groups"] = [];
  let left = 40;
  let first: HTMLElement | undefined;
  let last: HTMLElement | undefined;
  for (const list of scroller.querySelectorAll<HTMLElement>(".oh-rows")) {
    if (!left) break;
    const heading = list.previousElementSibling?.matches(".ob-heading") ? list.previousElementSibling : null;
    const nodes = Array.from(list.querySelectorAll<HTMLElement>(".oh-row[data-id]"))
      .filter((row) => {
        const rect = row.getBoundingClientRect();
        // Keep the visible rows and a row on either side for a small scroll while opening.
        return rect.bottom + rect.height > top && rect.top - rect.height < top + scroller.clientHeight;
      })
      .slice(0, left);
    if (instant) left -= nodes.length;
    if (nodes.length === 0) continue;
    const showHeading = heading !== null && nodes[0] === list.querySelector(".oh-row");
    first ??= showHeading && heading instanceof HTMLElement ? heading : nodes[0];
    last = nodes.at(-1);
    const words = (row: HTMLElement, field: string) =>
      row.querySelector(`.oh-row-${field}`)?.textContent?.trim().slice(0, 320) ?? "";
    groups.push({
      label: (list.getAttribute("aria-label") ?? "").slice(0, 100),
      heading: showHeading,
      ...(instant &&
        showHeading && {
          count: heading?.querySelector(".oh-groupheading-count")?.textContent ?? undefined,
          hot: heading?.querySelector(".oh-groupheading .oh-dot")?.getAttribute("data-kind") === "hot",
        }),
      rows: nodes.map((row) => ({
        id: row.dataset.id!,
        who: words(row, "who"),
        ...details?.get(row.dataset.id!),
        ...(instant && { address: words(row, "address-words") || undefined, at: instant(row.dataset.id!) }),
        subject: words(row, "subject"),
        preview: words(row, "preview"),
        when: words(row, "when"),
        unread: row.hasAttribute("data-unread"),
        offset: row.getBoundingClientRect().top - top,
      })),
    });
  }
  return first && last
    ? {
        ...(instant && { savedAt: Date.now(), jumpBack: showJumpBack(scroller) ? true : undefined }),
        groups,
        anchor,
        atTop: scroller.scrollTop === 0 ? true : undefined,
        // Preserve the live raster origin for curved edges as well as the visible anchor.
        top: Math.max(0, first.getBoundingClientRect().top - top + (instant ? scroller.scrollTop : 0)),
        bottom: Math.max(0, top + scroller.clientHeight - last.getBoundingClientRect().bottom),
      }
    : null;
}

/** Retain only drawing data for mounted rows, never a message or a live action. */
export function useRowDetails(id: string, read: () => RowDetails) {
  const details = useContext(OhboxStartupContext)?.details;
  useLayoutEffect(() => {
    if (!details) return;
    details.set(id, read());
    return () => {
      details.delete(id);
    };
  }, [details, id, read]);
}

export function useSaveViewport(
  startup: OhboxStartup,
  model: ReturnType<typeof useOhboxModel>,
  ready: boolean,
) {
  const engine = useEngineOrNull();
  const quick = useQuickState("ohbox");
  const skip = startup.mirror && (model.picked.size > 0 || quickTerms(quick.words).length > 0);
  useEffect(() => {
    if (!ready || skip) return;
    const scroller = model.listScrollerRef.current;
    if (!scroller) return;
    const save = (leave = false) => {
      const snapshot = takeSavedOhbox(
        scroller,
        startup.mirror
          ? (id) => {
              const message = engine?.read().get<EngineMessage>("message", id);
              const at = Date.parse(message?.sortAt ?? message?.date ?? "");
              return at && Number.isFinite(at) ? at : undefined;
            }
          : undefined,
        startup.details,
      );
      if (snapshot || model.surface === "empty") startup.save(snapshot, leave);
    };
    let timer: ReturnType<typeof setTimeout>;
    const queue = () => {
      clearTimeout(timer);
      timer = setTimeout(save, 250);
    };
    queue();
    scroller.addEventListener("scroll", queue, { passive: true });
    const off = startup.onLeave?.(() => save(true));
    return () => {
      off?.();
      clearTimeout(timer);
      scroller.removeEventListener("scroll", queue);
    };
  }, [engine, startup, ready, skip, model.surface, model.listScrollerRef, model.all]);
}
