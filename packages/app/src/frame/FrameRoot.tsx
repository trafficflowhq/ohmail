/**
 * THE APP'S ROOT: the `.oh-root` element every part stands in, and the root attributes the new design's
 * variants read, stamped on the document's element. The face and the old theme stay the old theme
 * provider's, which says `mono` and takes the attribute away for the other look: the frame writes `data-face` wherever
 * it finds none, at the start and after a change of look, and takes away only what it wrote. The document is the one
 * the root element was drawn in, never a global.
 */
import { createContext, useContext, useLayoutEffect, type ReactNode, type RefObject } from "react";
import { design } from "@ohmail/ui/base";
import { useGlass } from "./glass.js";
import "./placement.css";
import "./seam.generated.css";
import { ROOT_ATTRIBUTES, type RootAttribute } from "./root-attributes.js";

const FrameElement = createContext<RefObject<HTMLDivElement | null> | null>(null);

/** The element whose document owns the frame and its panes. */
export function useFrameElement() {
  return useContext(FrameElement);
}

type FrameRootProps = {
  /** The root element, held by the frame: a part that needs its window reads it here and draws no node to find it. */
  drawn: RefObject<HTMLDivElement | null>;
  attributes: Record<RootAttribute, string | null>;
  held?: boolean;
  children: ReactNode;
};

export function FrameRoot(props: FrameRootProps) {
  useGlass(props.drawn);
  return <FrameSurface {...props} />;
}

/** Runs `stamp` now and after every change of look, before the page is painted with it. */
function onLook(root: HTMLElement, stamp: () => void): () => void {
  stamp();
  if (typeof MutationObserver === "undefined") return () => undefined;
  const looks = new MutationObserver(stamp);
  looks.observe(root, { attributeFilter: ["data-face"] });
  return () => looks.disconnect();
}

export function FrameSurface({ drawn, attributes, held, children }: FrameRootProps) {
  useLayoutEffect(() => {
    const root = drawn.current!.ownerDocument.documentElement;
    let wrote = false;
    const unwatch = onLook(root, () => {
      if (root.hasAttribute("data-face")) return;
      root.setAttribute("data-face", "paper");
      wrote = true;
    });
    return () => {
      unwatch();
      if (wrote && root.dataset.face === "paper") root.removeAttribute("data-face");
    };
  }, [drawn]);
  const calendar = attributes["data-product"] === "cal";
  useLayoutEffect(() => {
    if (!calendar) return;
    const root = drawn.current!.ownerDocument.documentElement;
    let wrote = false;
    const take = () => {
      if (wrote && root.dataset.accent === design.productAccent.cal) delete root.dataset.accent;
      wrote = false;
    };
    const unwatch = onLook(root, () => {
      if (root.dataset.face === "mono") return take();
      if (root.dataset.accent !== undefined) return;
      root.dataset.accent = design.productAccent.cal;
      wrote = true;
    });
    return () => {
      unwatch();
      take();
    };
  }, [drawn, calendar]);
  useLayoutEffect(() => {
    const root = drawn.current!.ownerDocument.documentElement;
    const before = ROOT_ATTRIBUTES.map((name) => [name, root.getAttribute(name)] as const);
    return () => {
      for (const [name, value] of before) {
        if (value === null) root.removeAttribute(name);
        else root.setAttribute(name, value);
      }
    };
  }, [drawn]);
  /* A new window size answers the same words most times: only a word that changed is written. Taken off and put back,
     the page would be laid out without them in between, and what is scrolled would lose its place. */
  useLayoutEffect(() => {
    const root = drawn.current!.ownerDocument.documentElement;
    for (const name of ROOT_ATTRIBUTES) {
      const value = attributes[name];
      if (value === root.getAttribute(name)) continue;
      if (value === null) root.removeAttribute(name);
      else root.setAttribute(name, value);
    }
  }, [drawn, attributes]);
  return (
    <FrameElement.Provider value={drawn}>
      <div
        ref={drawn}
        className="oh-root fr-root"
        data-held={held ? "" : undefined}
        onPointerDownCapture={(event) => event.currentTarget.removeAttribute("data-keyboard")}
        onKeyDownCapture={(event) => {
          // An editable body matches focus-visible even on a click. Typing there keeps the way it was entered.
          if (event.key === "Tab" || !(event.target as HTMLElement).isContentEditable)
            event.currentTarget.toggleAttribute("data-keyboard", true);
        }}
      >
        {children}
      </div>
    </FrameElement.Provider>
  );
}
