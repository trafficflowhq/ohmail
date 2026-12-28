/** @vitest-environment jsdom */
/* While the head is scrolled under, the people line stays readable: the tree keeps it, only the pointer skips it. */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useReadingHeadMotion } from "../../src/mail/Reading/reading-head-motion.js";

const fixture = (top: number) => {
  const port = document.createElement("div");
  port.setAttribute("data-reading-scroll", "");
  Object.defineProperty(port, "scrollHeight", { value: 900 });
  Object.defineProperty(port, "clientHeight", { value: 400 });
  port.scrollTop = top;
  const header = document.createElement("header");
  Object.defineProperty(header, "offsetHeight", { value: 120 });
  const title = document.createElement("h2");
  title.className = "oh-readinghead-subject";
  title.style.fontSize = "20px";
  title.style.setProperty("--t-ui", "10px");
  title.style.setProperty("--s2", "5px");
  Object.defineProperty(title, "offsetHeight", { value: 40 });
  const byline = document.createElement("p");
  byline.className = "oh-readinghead-byline";
  byline.textContent = "Mia, Jo · Work";
  header.append(title, byline);
  port.append(header);
  document.body.append(port);
  return { port, header, byline };
};

afterEach(cleanup);

describe("the people line while the head is scrolled under", () => {
  it("at the far scroll the names stay readable: no inert, no hiding, only the pointer and selection turn off", () => {
    const { port, header, byline } = fixture(90);
    const view = renderHook(() => useReadingHeadMotion({ current: header }, "Trip", "Mia", false));
    expect(header.hasAttribute("data-back")).toBe(true);
    expect(byline.inert).toBeFalsy();
    expect(byline.getAttribute("aria-hidden")).toBeNull();
    expect(byline.style.pointerEvents).toBe("none");
    expect(byline.style.userSelect).toBe("none");
    view.unmount();
    expect(byline.style.pointerEvents).toBe("");
    expect(byline.style.userSelect).toBe("");
    port.remove();
  });

  it("at rest the line stands as it is: no back, no inert, no interaction turn", () => {
    const { port, header, byline } = fixture(0);
    renderHook(() => useReadingHeadMotion({ current: header }, "Trip", "Mia", false));
    expect(header.hasAttribute("data-back")).toBe(false);
    expect(byline.inert).toBeFalsy();
    expect(byline.style.pointerEvents).toBe("");
    expect(byline.style.userSelect).toBe("");
    port.remove();
  });
});
