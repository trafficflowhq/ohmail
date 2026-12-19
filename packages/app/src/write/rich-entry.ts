/**
 * WRITE's SCREEN ON THE MAIL GROUND, made once for every host that hands the ground: the letter for the place
 * `write` and the reply for the reader's slot, both over the one composer `mail/ground/WritingMount.tsx` stands. The
 * editor is the rich one, and the links it draws are read as the letter's body reads them (`@ohmail/letter-body`),
 * so a link in a letter being written is one the body would draw. Made at module scope: neither part changes
 * identity, and neither mounts again.
 */
import { createElement } from "react";
import { linkHref, useRenderedLinks } from "@ohmail/letter-body/links";
import { lazyView, LoadFailed } from "../frame/lazy-view.js";
import { letterBody } from "../reader/body/index.js";
import { ReplySheet } from "./reply-views.js";
import { preloadLetter, prepareReply, writeEntry } from "./entry.js";
import type { WriteEntry } from "./ports.js";

/** Make an editor with its own lazy load and retry state. */
export function createMailRichEditor(load = () => import("./editor/index.js")) {
  return lazyView(
    async () => {
      const { richEditor } = await load();
      return { default: richEditor({ href: linkHref, useRendered: useRenderedLinks }) };
    },
    {
      loading: ({ label }) => createElement("div", { role: "group", "aria-label": label, "aria-busy": true }),
      failed: (onRetry, { label }) =>
        createElement("div", { role: "group", "aria-label": label }, createElement(LoadFailed, { onRetry })),
    },
  );
}

export const MailRichEditor = createMailRichEditor();

/** Warm the same code-split views an early Write or Reply opens directly. */
export const prepareWriting = async (): Promise<void> => {
  const results = await Promise.allSettled([
    preloadLetter(),
    MailRichEditor.preload(),
    letterBody.preload(),
    ReplySheet.preload(),
  ]);
  for (const result of results) if (result.status === "rejected") throw result.reason;
};

/** Delegate once for virtual rows, the reader panel and both rail layouts. */
export function listenForWriting(root: HTMLElement) {
  function intent(event: Event) {
    const target = event.target as Element;
    if (target.closest(".oh-row[data-message-id]")) {
      void letterBody.preload().catch(() => {});
    } else if (
      target.closest('button[data-id="reply"], button[data-id="reply_all"], button[data-id="forward"]')
    ) {
      prepareReply(MailRichEditor);
    } else if (target.closest(".oh-rail-write button, .oh-dock-write")) {
      void preloadLetter().catch(() => {});
      void MailRichEditor.preload().catch(() => {});
    }
  }
  const events = ["pointerenter", "pointerdown", "focus"];
  for (const name of events) root.addEventListener(name, intent, true);
  return () => {
    for (const name of events) root.removeEventListener(name, intent, true);
  };
}

export const WRITE: WriteEntry = writeEntry({ editor: MailRichEditor });
