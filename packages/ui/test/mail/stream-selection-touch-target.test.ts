import { createRequire } from "node:module";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { SelectionCircle } from "../../src/mail/Lists/SelectionCircle.js";

import { Message } from "../../src/mail/Reading/Message.js";
import { MessageHead } from "../../src/mail/Reading/MessageHead.js";
import type { RowSwipe } from "../../src/mail/Lists/row-swipe.js";

const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test") as typeof import("@playwright/test");
const { build } = require("esbuild") as typeof import("esbuild");

const selection = { label: "Select the message.", active: false, onPress: () => {} };
const swipe: RowSwipe = {
  pulled: 0,
  tray: { label: "Message actions", choices: [], threshold: 40, open: false, show() {}, close() {} },
};

const surfaces = [
  ["a selection circle", h(SelectionCircle, { selection })],
  [
    "a folded stream heading with swipe actions",
    h(Message, {
      headingSwipe: { id: "letter", swipe },
      head: h(MessageHead, {
        sender: { name: "Casey", address: "" },
        stamp: { when: "Today", full: false, title: "Show the date." },
        selection: { control: selection, picked: false },
      }),
      children: "The letter.",
    }),
  ],
] as const;

it.each(surfaces)(
  "lets a finger select a message just outside its avatar in %s",
  async (_surface, element) => {
    const { outputFiles } = await build({
      stdin: {
        contents: `
        @import "../../../tokens/src/design/tokens.css";
        @import "../../src/base/base.css";
        @import "../../src/mail/Lists/selection-circle.css";
        @import "../../src/mail/Lists/row.css";
        @import "../../src/mail/Reading/message.css";
        @import "../../src/mail/Reading/message-head.css";
      `,
        resolveDir: import.meta.dirname,
        loader: "css",
      },
      bundle: true,
      write: false,
    });
    const markup = renderToStaticMarkup(element);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ hasTouch: true, viewport: { width: 674, height: 698 } });
      await page.setContent(`<!doctype html><html data-touch="1" data-device="phone" data-face="paper"><head>
      <style>${outputFiles[0]!.text}body { margin: 32px; }</style>
      </head><body><div class="oh-root">${markup}</div></body></html>`);
      const button = page.getByRole("button", { name: "Select the message." });
      const hits = await button.evaluate((control) => {
        const { x, y, width, height } = control.getBoundingClientRect();
        const centerX = x + width / 2;
        const centerY = y + height / 2;
        return [
          [centerX - 21, centerY],
          [centerX + 21, centerY],
          [centerX, centerY - 21],
          [centerX, centerY + 21],
        ].map(([left, top]) => control.contains(document.elementFromPoint(left!, top!)));
      });
      expect(hits).toEqual([true, true, true, true]);
    } finally {
      await browser.close();
    }
  },
);
