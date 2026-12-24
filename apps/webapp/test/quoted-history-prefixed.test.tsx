/** @vitest-environment jsdom */
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MessageBody } from "../../../packages/letter-body/src/MessageBody.js";

afterEach(cleanup);

function renderBody(props: { text: string; html: string | null }): HTMLElement {
  return render(<MessageBody owner={null} messageId="letter" {...props} />).container;
}

function visibleBody(container: HTMLElement): HTMLElement {
  const frame = container.querySelector("iframe")?.getAttribute("srcdoc");
  return frame ? new DOMParser().parseFromString(frame, "text/html").body : container;
}

const prefixedHistory = [
  ["German", "Am 10. Dezember um 10:30 schrieb eine Kollegin <writer@example.invalid>:"],
  ["English", "On December 10 at 10:30 a colleague wrote:"],
  ["French", "Le 10 décembre à 10:30 une collègue a écrit :"],
] as const;

it.each(prefixedHistory)("folds a %s plain-text quote with empty and nested lines", (_language, attribution) => {
  const el = renderBody({
    text: ["Here is the update.", "", "-- ", "The workshop", "", ">", `> ${attribution}`, "> Earlier wording.", "> ", ">>Older wording."].join("\n"),
    html: null,
  });
  expect(el.textContent).toContain("The workshop");
  const toggle = screen.getByRole("button", { name: "Show quoted text" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(el.textContent).not.toContain("Earlier wording.");
  fireEvent.click(toggle);
  expect(el.textContent).toContain(attribution);
  expect(el.textContent).toContain("Older wording.");
});

it.each(prefixedHistory)("folds a %s HTML quote after an inline picture", (_language, attribution) => {
  const escaped = attribution.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const el = renderBody({
    text: "",
    html: `<div>Here is the update.<br><img src="cid:diagram" alt="Diagram" width="200"><br><br>&gt; ${escaped}<br>&gt; Earlier wording.<br>&gt;&nbsp;<br>&gt;&gt;Older wording.</div>`,
  });
  const toggle = screen.getByRole("button", { name: "Show quoted text" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  const visible = () => visibleBody(el).textContent;
  expect(visibleBody(el).querySelector("img")?.getAttribute("alt")).toBe("Diagram");
  expect(visible()).toContain("Here is the update.");
  expect(visible()).not.toContain("Earlier wording.");
  fireEvent.click(toggle);
  expect(visible()).toContain(attribution);
  expect(visible()).toContain("Older wording.");
});

it("keeps the questions and inline answers together", () => {
  const el = renderBody({
    text: "Here is the update.\n\nOn December 10 a colleague wrote:\n> Can we meet?\n\nYes, at noon.\n\n> Can we use the workshop?",
    html: null,
  });
  expect(screen.queryByRole("button", { name: "Show quoted text" })).toBeNull();
  expect(el.textContent).toContain("Can we use the workshop?");
});

it("folds the trailing quote block after an inline response", () => {
  const el = renderBody({
    text: "> First part\n\nHere is my response.\n\n> Second part",
    html: null,
  });
  expect(el.textContent).toContain("First part");
  expect(el.textContent).toContain("Here is my response.");
  expect(el.textContent).not.toContain("Second part");
  fireEvent.click(screen.getByRole("button", { name: "Show quoted text" }));
  expect(el.textContent).toContain("Second part");
});

it("keeps a separately attributed question after an inline answer", () => {
  const el = renderBody({
    text: "",
    html: "<div>Here is the update.<br>&gt; Can we meet?<br>Yes, at noon.<br><br>&gt; On December 10 a colleague wrote:<br>&gt; Can we use the workshop?</div>",
  });
  expect(screen.queryByRole("button", { name: "Show quoted text" })).toBeNull();
  expect(visibleBody(el).textContent).toContain("Can we use the workshop?");
});

it("folds history within a single preformatted text node", () => {
  const el = renderBody({
    text: "",
    html: "<pre>Here is the update.\n\n&gt; Am 10. Dezember um 10:30 schrieb eine Kollegin:\n&gt; Earlier wording.\n&gt; \n&gt;&gt;Older wording.\n-- \nThe workshop</pre>",
  });
  expect(visibleBody(el).querySelector("pre")?.textContent).toContain("Here is the update.");
  expect(visibleBody(el).textContent).toContain("The workshop");
  expect(visibleBody(el).textContent).not.toContain("Earlier wording.");
  fireEvent.click(screen.getByRole("button", { name: "Show quoted text" }));
  expect(visibleBody(el).querySelector("pre")?.textContent).toContain("\n> Earlier wording.\n> \n>>Older wording.");
  fireEvent.click(screen.getByRole("button", { name: "Hide quoted text" }));
  expect(visibleBody(el).textContent).not.toContain("Earlier wording.");
});
