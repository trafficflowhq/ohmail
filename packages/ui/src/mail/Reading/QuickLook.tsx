import {
  useContext,
  useLayoutEffect,
  useRef,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { portalRenderer } from "../../base/Overlays/portal-renderer.js";
import { Button, KeyHint, Overlay } from "../../base/index.js";
import type { IconName } from "../../icons/Icon.js";
import "./quick-look.css";

interface Way {
  label: string;
  onPress?: () => void;
}

export interface QuickLookProps {
  open: boolean;
  onClose: () => void;
  returnFocus?: () => HTMLElement | null;
  /** Stand over the whole window and keep paste and drop away from the composer. */
  portal?: boolean;
  /** Its name, said to a screen reader. */
  label: string;
  /** The file's name, and its facts in one line: kind, size, which of how many. */
  name: string;
  facts: string;
  kind?: "image" | "pdf" | "text" | "other";
  download?: Way & { busy?: boolean };
  /** Every file of the letter at once. */
  all?: Way & { busy?: boolean };
  close: { label: string };
  /** The file before and the file after. A side with no file has no arrow. */
  prev?: Way;
  next?: Way;
  /** The page before and the page after, where the file has pages. `end`: there is none that way. */
  pageCount?: string;
  pages?: { up: Way & { end?: boolean }; down: Way & { end?: boolean } };
  /** The keys at its foot: what each does, and the keys that do it. */
  hints?: readonly { label: string; keys: readonly string[] }[];
  /** The look itself: the picture, the page, the text. */
  children: ReactNode;
}

const round = (side: "prev" | "next", way: Way, icon: IconName) => (
  <span className="oh-quicklook-nav" data-side={side}>
    <Button kind="two" icon={icon} label={way.label} onPress={way.onPress} />
  </span>
);

/** Looking at a file, over the whole view. One Quick Look everywhere a file stands. */
export function QuickLook(props: QuickLookProps) {
  const renderPortal = useContext(portalRenderer);
  const { open, onClose, label, kind, prev, next, pages, hints, children } = props;
  const stage = useRef<HTMLDivElement | null>(null);
  // The arrow or page button that held the keys, so their loss can be told from a shift inside the stage.
  const side = useRef<HTMLElement | null>(null);
  const watchSide = (event: FocusEvent<HTMLElement>) => {
    const button = (event.target as HTMLElement).closest("button");
    if (
      button instanceof HTMLElement &&
      (button.closest("[data-side]") || button.closest(".oh-quicklook-pager"))
    ) {
      side.current = button;
    } else if (event.target !== document.body) {
      side.current = null;
    }
  };
  // When a file change or the last page takes the arrow away, the keys would fall to the page; give them the dialog once.
  useLayoutEffect(() => {
    if (!open) {
      side.current = null;
      return;
    }
    const holder = side.current;
    if (!holder || (holder.isConnected && !holder.matches(":disabled"))) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== holder && active.isConnected) return;
    const dialog = stage.current?.closest('[role="dialog"]');
    if (!(dialog instanceof HTMLElement)) return;
    dialog.focus({ preventScroll: true });
    side.current = null;
  });
  const keys = (event: KeyboardEvent<HTMLDivElement>): boolean => {
    // Any modifier chord (shift, alt, ctrl, meta) stays with the browser: selection, history, reader.
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
    const run =
      event.key === " "
        ? (event.target as HTMLElement).closest("button")
          ? undefined
          : onClose
        : event.key === "ArrowLeft"
          ? prev?.onPress
          : event.key === "ArrowRight"
            ? next?.onPress
            : event.key === "ArrowUp"
              ? pages?.up.end
                ? undefined
                : pages?.up.onPress
              : event.key === "ArrowDown"
                ? pages?.down.end
                  ? undefined
                  : pages?.down.onPress
                : undefined;
    if (!run) return false;
    event.preventDefault();
    run();
    return true;
  };
  const look = (
    <Overlay
      open={open}
      onClose={onClose}
      returnFocus={props.returnFocus}
      label={label}
      className="oh-quicklook"
      scrimMotion="backdrop"
      first={(box) => box}
      onKey={keys}
    >
      {quickLookHead(props, watchSide)}
      <div className="oh-quicklook-stage" ref={stage} onFocusCapture={watchSide}>
        {prev ? round("prev", prev, "back") : null}
        <div className="oh-quicklook-look" data-kind={kind}>
          {children}
        </div>
        {next ? round("next", next, "back") : null}
      </div>
      {hints?.length ? (
        <footer className="oh-quicklook-foot">
          {hints.map((hint) => (
            <span key={hint.label} className="oh-quicklook-hint">
              {hint.keys.map((key) => (
                <KeyHint key={key} shown>
                  {key}
                </KeyHint>
              ))}
              {hint.label}
            </span>
          ))}
        </footer>
      ) : null}
    </Overlay>
  );
  if (!props.portal || !open || typeof document === "undefined") return look;
  const keepHere = (event: SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  return renderPortal(
    <div onPaste={keepHere} onDragOver={keepHere} onDrop={keepHere}>
      {look}
    </div>,
    document.body,
  );
}

function quickLookHead(
  { name, facts, pageCount, pages, all, download, close, onClose, prev, next }: QuickLookProps,
  watch: (event: FocusEvent<HTMLElement>) => void,
) {
  return (
    <header className="oh-quicklook-head" onFocusCapture={watch}>
      <div
        className="oh-quicklook-id"
        aria-live={prev || next ? "polite" : undefined}
        aria-atomic={prev || next ? "true" : undefined}
      >
        <b className="oh-quicklook-name">{name}</b>
        <span className="oh-quicklook-facts">{facts}</span>
      </div>
      <div className="oh-quicklook-tools">
        {pages || pageCount ? (
          <span className="oh-quicklook-pager">
            {pages ? (
              <span data-turned="">
                <Button
                  kind="quiet"
                  size="s"
                  icon="down"
                  label={pages.up.label}
                  disabled={pages.up.end}
                  onPress={pages.up.onPress}
                />
              </span>
            ) : null}
            {pageCount ? (
              <span className="oh-quicklook-page-count" role="status" aria-atomic="true">
                {pageCount}
              </span>
            ) : null}
            {pages ? (
              <Button
                kind="quiet"
                size="s"
                icon="down"
                label={pages.down.label}
                disabled={pages.down.end}
                onPress={pages.down.onPress}
              />
            ) : null}
          </span>
        ) : null}
        {all ? (
          <span className="oh-quicklook-all" aria-busy={all.busy || undefined}>
            <Button kind="quiet" size="s" busy={all.busy} onPress={all.onPress}>
              {all.label}
            </Button>
          </span>
        ) : null}
        {download ? (
          <span className="oh-quicklook-save">
            <Button
              kind="two"
              size="s"
              icon="download"
              label={download.label}
              busy={download.busy}
              onPress={download.onPress}
            >
              {download.label}
            </Button>
          </span>
        ) : null}
        <Button kind="quiet" size="s" icon="x" label={close.label} onPress={onClose} />
      </div>
    </header>
  );
}
