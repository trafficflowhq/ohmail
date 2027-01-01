// @vitest-environment jsdom
import { expect, it } from "vitest";
import { sanitizeMailHtml } from "../src/MessageBody.js";

const drawn = (html: string) => sanitizeMailHtml(html, { remoteImages: true }).html;

it.each([
  ["height:100vh", "height:600px;min-height:var(--ohmail-holds,fit-content) !important"],
  ["color:red; HEIGHT : 100vh !important ;top:0", "color:red; HEIGHT : 600px !important;min-height:var(--ohmail-holds,fit-content) !important;top:0"],
  ["line-height:10vh;max-height:100vh;height:50px", "line-height:60px;max-height:600px;height:50px"],
  ["min-height: 100vh !important", "min-height: 600px !important"],
  ["height:calc(100vh - 20px)", "height:calc(600px - 20px);min-height:var(--ohmail-holds,fit-content) !important"],
  ["margin:-12.5vh auto 0", "margin:-75px auto 0"],
  ["height:100svh;max-height:150dvh", "height:600px;min-height:var(--ohmail-holds,fit-content) !important;max-height:900px"],
  ["--tall:.5vh", "--tall:3px"],
])("a letter's own %s is written out before it reaches the frame", (from, to) => {
  const styled = document.createElement("div");
  styled.innerHTML = drawn(`<div id="a" style="${from}">Am See</div>`);
  expect(styled.querySelector("div[style]")!.getAttribute("style")).toBe(to);
  expect(drawn(`<style>.hero{${from}}</style><div class="hero">Am See</div>`)).toContain(`.hero{${to}}`);
});

it("names, strings, comments and widths stay as they are", () => {
  const css =
    '.h-100vh{width:50vw}.min-h-\\[100vh\\]{color:red}.a::after{content:"up to 100vh;height:100vh"}' +
    ".h-\\(100vh\\){top:10vhx}.b::after{content:'it\\' 5vh'}";
  expect(drawn(`<style>${css}</style><div class="h-100vh">Am See</div>`)).toContain(css);
});

it("a comment and an address in a style attribute stay, and the height behind them is written out", () => {
  const styled = document.createElement("div");
  styled.innerHTML = drawn(`<div style="/* it's 100vh */ background:url(data:image/gif;x=5vh) ; height:50vh">Am See</div>`);
  const style = styled.querySelector("div[style]")!.getAttribute("style")!;
  expect(style).toContain("/* it's 100vh */");
  expect(style).toMatch(/height:300px;min-height:var\(--ohmail-holds,fit-content\) !important$/);
});

it("a sheet made to be slow to read is read at once", () => {
  const hostile = ["height:", "url(", '"', "'", "/*", "\\", "height", "1", "height:1vh "].map((part) => part.repeat(40_000));
  const from = performance.now();
  for (const css of hostile) drawn(`<div style='${css.replaceAll("'", "&#39;")}'>Am See</div>`);
  expect(performance.now() - from).toBeLessThan(20_000);
}, 60_000);
