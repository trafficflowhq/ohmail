// Passed to page.evaluate. Keep the geometry and the words in the browser. Only
// selectors and measurements, never the contents of a letter, enter a failure.
export function inspectScreen({ screen = "", language, surface, emptyPath } = {}) {
  const issues = [];
  const reported = new Map();
  const slack = 3;
  const words = /[\p{L}\p{N}]/u;
  const control =
    'button,a[href],input,textarea,select,[role="button"],[role="tab"],[role="switch"],[role="checkbox"],[role="menuitem"],[role="option"],[contenteditable="true"]';
  const labels =
    'label,legend,dt,[role="heading"],h1,h2,h3,h4,h5,h6,.oh-listhead-title,.oh-railentry-name,.oh-dock-word,.oh-empty-label,.oh-empty-line,.oh-settingshead-title,.oh-recipients-label,.oh-settingline-label,.oh-settingfilter-label,.oh-ecard-term,.oh-report-said,.oh-report-why';
  const primary =
    '.oh-composer-foot,.oh-attachroom,.write-verbs button[data-id="send"],.oh-dialog-acts,.oh-dialog-acts button,.oh-ecard-foot,.oh-ecard-foot button,.oh-evform-verbs button,[role="dialog"] footer,dialog footer,[role="dialog"] footer button,[role="dialog"] button[type="submit"]';
  const toast = ".oh-report,.oh-toast.on,[data-toast]";
  const name = (el) => el.localName + [...el.classList].map((c) => "." + c).join("");
  function fail(rule, el, detail = "") {
    if (!reported.has(el)) reported.set(el, new Set());
    if (reported.get(el).has(rule)) return;
    reported.get(el).add(rule);
    issues.push({ rule, element: name(el), detail });
  }
  const all = (sel) => Array.from(document.querySelectorAll(sel));
  const box = (el) => el.getBoundingClientRect();
  function visible(el) {
    if (el.closest(".oh-row-swipe-actions:not(:focus-within)")) return false;
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const r = box(el);
    return (
      ((r.width > 1 && r.height > 1) ||
        ((r.width === 0 || r.height === 0) &&
          el.matches(labels + ",.oh-dialog-acts,footer,button:not(.oh-row-address)"))) &&
      !el.closest("[inert]")
    );
  }
  const walk = (el, visit) => {
    const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = nodes.nextNode(); n; n = nodes.nextNode()) {
      if (n.data.trim() && n.parentElement instanceof HTMLElement && visible(n.parentElement)) visit(n);
    }
  };
  function rectangles(node, start = 0, end = node.length) {
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    return Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
  }
  function lines(rects) {
    const centers = [];
    for (const r of rects) {
      const y = r.top + r.height / 2;
      if (!centers.some((c) => Math.abs(c - y) < r.height / 2)) centers.push(y);
    }
    return centers.length;
  }
  const displayed = (el) => {
    let text = "";
    walk(el, (node) => {
      if (
        !node.parentElement.closest("kbd,.oh-dock-count,.oh-railentry-count,.oh-railentry-digit,.oh-key") &&
        rectangles(node).length
      )
        text += node.data;
    });
    return text;
  };
  if (language && document.documentElement.lang !== language)
    fail("language", document.documentElement, language);

  // A summary or a count is no substitute for the name of the section.
  for (const row of all("[data-settings-menu] .oh-row").filter(visible)) {
    const title = row.querySelector(".oh-row-who");
    if (!title || !visible(title) || !words.test(displayed(title))) fail("blank", row, "section name");
  }

  // Compare against the destinations promised by this account, independently
  // of the rows that drive navigation. Report every missing entry.
  function requireEntry(id, selector) {
    if (!all(selector).some(visible)) issues.push({ rule: "destination", element: selector, detail: id });
  }
  if (["compose", "recipients", "attachments"].includes(screen))
    requireEntry("send", '.write-verbs button[data-id="send"]');
  if (screen.startsWith("edit-")) {
    const actions = all(".oh-evform-verbs button").filter(visible);
    if (actions.length !== 2) fail("unreachable", document.body, "edit actions");
    for (const button of actions) {
      const r = box(button);
      if (!button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)))
        fail("unreachable", button);
    }
  }
  if (screen.endsWith("-navigation")) {
    const rail = [
      "ohbox",
      "action",
      "news",
      "receipts",
      "screener",
      "later",
      "parked",
      "resurface",
      "history",
      "search",
      "drafts",
      "settings",
    ];
    if (innerWidth < 1280) rail.push("trash");
    for (const id of rail) requireEntry(id, '[data-rail-id="' + id + '"] .oh-railentry');
  }
  if (screen === "settings" || screen === "calendar-settings") {
    const calendar = screen === "calendar-settings";
    const ids = [
      "general",
      "notifications",
      "mailboxes",
      "screener",
      "needs-action",
      "ai",
      "away",
      "rules",
      "tags",
      "folders",
      "signatures",
      "calaccounts",
      "devices",
      "security",
      "account",
      "about",
    ];
    if (surface === "desktop") ids.push("desktop", "help");
    else ids.push("invites");
    if (calendar) ids.push("calview", "calmail");
    for (const id of ids)
      requireEntry(
        id,
        '[data-settings-menu="' + (calendar ? "calendar" : "") + '"] .oh-row[data-id="' + id + '"]',
      );
  }
  if (screen.endsWith("-empty")) {
    const list = screen === "ohbox-empty" ? ".ob-list" : ".pl-list";
    if (
      !emptyPath ||
      location.hash.split("?")[0] !== "#/" + emptyPath ||
      !all(list + " .oh-empty:not([role=status]) .oh-empty-label").some(visible)
    )
      fail("unsettled", document.body, screen);
  }

  const key = /^(?:[a-z][\w-]*\.)+[a-z][\w-]*$/i;
  const units = /\b(\d+)\s*(minutes?|minuten?|mins?|seconds?|sekunden?|hours?|stunden?)\b/gi;
  function copy(el, value) {
    const s = value.trim().replace(/\s*\(\d+\)$/, "");
    if (key.test(s) && !/\.(png|jpeg|jpg|pdf|txt|test)$/i.test(s)) fail("translation", el);
    for (const duration of s.matchAll(units))
      if (Number(duration[1]) >= (/^h|^st/i.test(duration[2]) ? 24 : 60)) fail("units", el);
  }
  for (const el of all(
    labels +
      ",button,a[href],[role=button],[role=switch],[role^=menuitem],nav a,nav [role=tab],.oh-empty," +
      toast,
  ).filter(visible)) {
    const text = displayed(el);
    const field = el.matches("label") && el.control && words.test(el.control.placeholder || "");
    const row =
      el.matches(".oh-railentry,nav button:not(.oh-dock-entry,.oh-dock-write)") &&
      el.querySelector(".oh-railentry-name,.oh-dock-count");
    // A control that shows a sign alone carries its name itself. A title names nothing here: the tip is the app's own.
    const said =
      el.ariaLabel ||
      (el.getAttribute("aria-labelledby") ?? "")
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.innerText ?? "")
        .join(" ");
    const namedIcon =
      !row &&
      !el.matches(labels) &&
      !text.trim() &&
      words.test(said) &&
      (el.matches(
        '.oh-tagline-hue,.oh-selection-circle,[role="switch"],.cal-ag-grab,.oh-ev-hd,.cal-rail-swatches',
      ) ||
        [...el.querySelectorAll("svg, img, [role=img]")].some(visible));
    // A row's open control lies under the row's own lines and is named by them.
    const rowOpen =
      el.matches(".oh-row-open") &&
      words.test(
        el.ariaLabel ||
          (el.getAttribute("aria-labelledby") ?? "")
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.innerText ?? "")
            .join(" "),
      );
    if (!words.test(text) && !namedIcon && !field && !rowOpen) fail("blank", el);
    // The system would draw its own tooltip beside the app's.
    if (!row && !words.test(text) && el.matches("button,a[href],[role=button],[role=switch],[role^=menuitem]") && el.hasAttribute("title"))
      fail("title", el);
    copy(el, text);
  }
  for (const el of all("input,textarea,select").filter(visible)) {
    const label =
      [...el.labels].map(displayed).join("") ||
      el.ariaLabel ||
      el.placeholder ||
      el
        .getAttribute("aria-labelledby")
        ?.split(/\s+/)
        .map((id) => document.getElementById(id)?.innerText)
        .join("");
    if (!words.test(label ?? "")) fail("blank", el);
  }
  for (const el of all("[aria-label],[placeholder],[title]").filter(visible)) {
    for (const attr of ["aria-label", "placeholder", "title"]) {
      const value = el.getAttribute(attr);
      if (value !== null) copy(el, value);
    }
  }

  // A sheet can lose its right edge while every current line of copy still fits.
  for (const el of all(".oh-sheet-scroll").filter(visible)) {
    const r = box(el);
    // A scroll box may reach into the margin to leave its card's shadow room; its padding stays empty.
    const style = getComputedStyle(el);
    const left = r.left + parseFloat(style.paddingLeft);
    const right = r.right - parseFloat(style.paddingRight);
    if (left < -slack || right > innerWidth + slack || el.scrollWidth > el.clientWidth + slack)
      fail("clipped", el, "sheet width");
  }
  // Placeholder text lives in the browser's internal tree, outside a DOM Range.
  const measure = document.createElement("canvas").getContext("2d");
  for (const el of all("input[placeholder]").filter(visible)) {
    if (el.value || !el.placeholder) continue;
    const style = getComputedStyle(el);
    const hint = getComputedStyle(el, "::placeholder");
    if (style.textOverflow === "ellipsis" || hint.textOverflow === "ellipsis") continue;
    measure.font = hint.font || style.font;
    measure.letterSpacing = hint.letterSpacing === "normal" ? "0px" : hint.letterSpacing;
    const space = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (measure.measureText(el.placeholder).width > space + slack) fail("clipped", el, "field hint");
  }

  const scroll = (value) => value === "auto" || value === "scroll";
  function outside(rect, el, fixed) {
    let x = true,
      y = true;
    for (let p = el.parentElement; p; p = p.parentElement) {
      const style = getComputedStyle(p);
      const r = box(p);
      if (!fixed && p.matches(".oh-over")) break;
      // The mail list deliberately wraps optional metadata onto a hidden
      // second line. A partly clipped item or a collapsed heading still fails.
      const optional =
        (p.matches(".oh-row-address:not([data-domain])") && el.matches(".oh-row-address-words")) ||
        (p.matches(".oh-row-labels,.sc-mailbox-badge") && el.matches(".oh-tag"));
      if (
        !fixed &&
        optional &&
        style.flexWrap === "wrap" &&
        style.overflow === "hidden" &&
        r.height > 0 &&
        (rect.top >= r.bottom || rect.left >= r.right)
      )
        return;
      if (!fixed && (r.width === 0 || r.height === 0) && style.overflow === "hidden")
        return p.closest('[aria-hidden="true"],[hidden],[inert]') ? undefined : name(p);
      if (!fixed && style.textOverflow === "ellipsis" && style.overflowX !== "visible")
        rect = { left: r.left, right: r.right, top: rect.top, bottom: rect.bottom };
      if (!fixed) {
        if (scroll(style.overflowX) && p.scrollWidth > p.clientWidth + slack) x = false;
        if (scroll(style.overflowY) && p.scrollHeight > p.clientHeight + slack) y = false;
      }
      if (x && style.overflowX !== "visible" && (rect.left < r.left - slack || rect.right > r.right + slack))
        return name(p);
      if (y && style.overflowY !== "visible" && (rect.top < r.top - slack || rect.bottom > r.bottom + slack))
        return name(p);
      if (!fixed && style.position === "fixed") break;
    }
    if (x && (rect.left < -slack || rect.right > innerWidth + slack)) return "window width";
    if (fixed && (rect.top < -slack || rect.bottom > innerHeight + slack)) return "window height";
  }
  const seen = new Set();
  walk(document.body, (node) => {
    const el = node.parentElement;
    const css = getComputedStyle(el);
    const rects = rectangles(node);
    if (!rects.length) return;
    copy(el, node.data);
    if (!seen.has(el)) {
      seen.add(el);
      if (el.children.length && el.innerText?.length < 220) copy(el, el.innerText);
    }
    const dx = el.scrollWidth - el.clientWidth,
      dy = el.scrollHeight - el.clientHeight;
    // Touch targets often extend past their text via pseudo-elements.
    const r = box(el);
    const tooWide = rects.some((t) => t.left < r.left - slack || t.right > r.right + slack);
    const tooTall = rects.some((t) => t.top < r.top - slack || t.bottom > r.bottom + slack);
    const clamped = Number(css.webkitLineClamp) > 0 && css.overflowY === "hidden";
    if (
      (dx > slack && tooWide && !scroll(css.overflowX) && css.textOverflow !== "ellipsis") ||
      (dy > slack && tooTall && !scroll(css.overflowY) && !clamped)
    )
      fail("overflow", el, `${dx} x ${dy}`);
    if (el.closest(labels + ",button,[role=button],nav,.oh-text") && lines(rects) > 1) {
      for (const match of node.data.matchAll(/[\p{L}\p{M}]{2,}/gu)) {
        if (lines(rectangles(node, match.index, match.index + match[0].length)) > 1 && css.hyphens !== "auto")
          fail("split", el);
      }
    }
    const ellipsis =
      (css.textOverflow === "ellipsis" || Number(css.webkitLineClamp) > 0) && css.overflowX !== "visible";
    for (const r of ellipsis ? [box(el)] : rects) {
      const clipped = outside(r, el, false);
      if (clipped) fail("clipped", el, clipped);
    }
  });
  for (const el of all(toast).filter(visible)) {
    // At the list's foot beside the reading column a long report takes a second line by design. Its verbs are not
    // the words it says: beside two lines a verb stands between them, and is no third.
    const listFoot = !!el.closest('.fr-report[data-anchor="list"]');
    const rects = [];
    walk(el, (n) => {
      if (!n.parentElement.closest("button")) rects.push(...rectangles(n));
    });
    const count = lines(rects);
    if (count > (innerWidth >= 1024 && !listFoot ? 1 : 2)) fail("toast", el, String(count));
  }
  for (const el of all(primary).filter(visible)) {
    const edge = outside(box(el), el, true);
    if (edge) fail("fixed", el, edge);
  }
  const layer = (el) =>
    el.closest(
      '[role="dialog"],dialog,[role="menu"],[popover],.oh-report,.cal-event-backdrop,.oh-veil,.oh-scrim,.oh-dock',
    );
  const controls = all(control)
    .filter((el) => visible(el) && getComputedStyle(el).pointerEvents !== "none")
    .map((el) => ({ el, r: box(el), layer: layer(el) }))
    .filter(({ r }) => r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth)
    .sort((a, b) => a.r.top - b.r.top);
  for (const [index, { el, r, layer: own }] of controls.entries()) {
    const related = (other) => {
      // Row and its sibling verbs share a slot. Verbs must still be clear of one another.
      // The sender is the background of the message header grid. Its
      // second line has separate, independently clickable recipients.
      if (
        (el.matches(".oh-messagehead-sender") || other.matches(".oh-messagehead-sender")) &&
        el.closest(".oh-messagehead") &&
        el.closest(".oh-messagehead") === other.closest(".oh-messagehead")
      )
        return true;
      const slot = el.closest(".oh-row-slot");
      if (
        slot &&
        slot === other.closest(".oh-row-slot") &&
        (el.matches(".oh-row") || other.matches(".oh-row"))
      )
        return true;
      // The row's open control lies under everything else its slot or row draws.
      const host = (node) => node.closest(".oh-row-slot") ?? node.closest(".oh-row");
      if (
        host(el) &&
        host(el) === host(other) &&
        (el.matches(".oh-row-open") || other.matches(".oh-row-open"))
      )
        return true;
      return el.contains(other) || other.contains(el) || other.closest("label")?.control === el;
    };
    const x = r.left + r.width / 2,
      y = r.top + r.height / 2;
    const top = document.elementFromPoint(x, y);
    if (
      top &&
      (!layer(top) || layer(top) === own) &&
      !related(top) &&
      document.elementsFromPoint(x, y).includes(el)
    )
      fail("overlap", el, name(top));
    for (let j = index + 1; j < controls.length; j++) {
      const { el: other, r: b, layer: theirs } = controls[j];
      if (b.top >= r.bottom - slack) break;
      if (own !== theirs || related(other)) continue;
      const left = Math.max(r.left, b.left),
        right = Math.min(r.right, b.right);
      const t = Math.max(r.top, b.top),
        bottom = Math.min(r.bottom, b.bottom);
      if (right - left <= slack || bottom - t <= slack) continue;
      const stack = document.elementsFromPoint((left + right) / 2, (t + bottom) / 2);
      if (stack.includes(el) && stack.includes(other)) fail("overlap", el, name(other));
    }
  }
  return issues;
}

export async function settleScreen() {
  await document.fonts.ready;
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  for (const card of document.querySelectorAll(".oh-ecard")) {
    const entries = card
      .getAnimations()
      .filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime));
    await Promise.allSettled(entries.map((animation) => animation.finished));
  }
}

// A settings heading and the send controls can mount a chunk ahead of the
// pane and editor. Check their contents before settling or inspecting a view.
export function viewReady(name) {
  const shown = (selector) =>
    [...document.querySelectorAll(selector)].some(
      (node) => node.checkVisibility({ visibilityProperty: true }) && node.getClientRects().length,
    );
  if (shown('.oh-empty[role="status"]') || document.querySelector('.fr-reading [aria-busy="true"],[data-reading-scroll] [aria-busy="true"]'))
    return false;
  if (name === "compose") return shown('.oh-composer [contenteditable="true"]');
  if (/^(calendar-)?settings-/.test(name) ||
      ((name === "settings" || name === "calendar-settings") && shown(".oh-settingshead-title")))
    return shown('[data-reading-scroll] .oh-sheet-run .oh-settingline, [data-reading-scroll] .oh-sheet-run > :not(.oh-empty[role="status"]):not(.view-fail)');
  return true;
}
