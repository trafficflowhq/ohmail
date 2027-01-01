/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import {
  DEFERRED_SRC_ATTR, DEFERRED_STYLE_ATTR, DEFERRED_URLS_ATTR, PARK_FLAT_ATTR, createProxiedImageQueue,
} from "../src/proxied-images.js";

describe("picture slot elapsed", () => {
  it("a wall clock jump forward leaves a flight alone; only monotonic age ends it", async () => {
    vi.useFakeTimers();
    const queue = createProxiedImageQueue(1);
    const imgs: HTMLImageElement[] = [];
    const wallSpy = vi.spyOn(Date, "now");
    const monoSpy = vi.spyOn(performance, "now");
    const asked: string[] = [];
    const reports: boolean[] = [];
    const resolve = (address: string): Promise<string | null> => {
      asked.push(address);
      return new Promise<string | null>(() => {});
    };
    try {
      wallSpy.mockReturnValue(1000);
      monoSpy.mockReturnValue(0);
      for (const address of ["a", "b"]) {
        const img = document.createElement("img");
        img.setAttribute(DEFERRED_SRC_ATTR, address);
        document.body.append(img);
        imgs.push(img);
      }
      queue.admit(document, (failed) => reports.push(failed), resolve);
      expect(asked).toEqual(["a"]);
      expect(queue.inFlight()).toBe(1);
      expect(reports).toEqual([]);

      // The wall clock jumps far past the slot limit while only fifty ms pass.
      wallSpy.mockReturnValue(3601050);
      monoSpy.mockReturnValue(50);
      await vi.advanceTimersByTimeAsync(50);
      expect(asked).toEqual(["a"]);
      expect(queue.inFlight()).toBe(1);
      expect(reports).toEqual([]);

      // Monotonic time alone now outstays the slot limit: a's flight ends and b starts.
      monoSpy.mockReturnValue(15050);
      wallSpy.mockReturnValue(3616050);
      await vi.advanceTimersByTimeAsync(50);
      expect(asked).toEqual(["a", "b"]);
      expect(reports).toEqual([true]);
      expect(queue.inFlight()).toBe(1);
    } finally {
      queue.release(document);
      for (const img of imgs) img.remove();
      wallSpy.mockRestore();
      monoSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe("a picture on a slow line", () => {
  const PICTURE = `data:image/png;base64,${btoa("picture")}`;
  /** Two pictures and a banner behind them; `bring` answers what was asked last for an address. */
  function letter(max = 6) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const box = document.createElement("div");
    box.innerHTML =
      `<p style="background:none" ${DEFERRED_STYLE_ATTR}='background:url("banner")' ${DEFERRED_URLS_ATTR}='["banner"]'></p>` +
      ["a", "b"].map((name) => `<img src="blank" ${DEFERRED_SRC_ATTR}="${name}" ${PARK_FLAT_ATTR}="1">`).join("");
    document.body.append(box);
    const complete = vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    const width = vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(10);
    const queue = createProxiedImageQueue(max);
    const asked: string[] = [];
    const reports: boolean[] = [];
    const writes: string[] = [];
    const answers = new Map<string, ((data: string | null) => void)[]>();
    const style = () => box.querySelector("p")!.getAttribute("style")!;
    queue.admit(document, (failed) => reports.push(failed), (address) => {
      asked.push(address);
      return new Promise((done) => answers.set(address, [...(answers.get(address) ?? []), done]));
    }, (write) => { writes.push(style()); write(); writes.push(style()); });
    return {
      queue, asked, reports, writes, style,
      src: (name: "a" | "b") => box.querySelectorAll("img")["ab".indexOf(name)]!.getAttribute("src"),
      flat: () => [...box.querySelectorAll("img")].map((img) => img.hasAttribute(PARK_FLAT_ATTR)),
      async bring(address: string, data: string | null, which = 0) {
        answers.get(address)![which]!(data);
        await vi.advanceTimersByTimeAsync(60);
      },
      end() {
        queue.release(document);
        box.remove();
        complete.mockRestore();
        width.mockRestore();
        vi.useRealTimers();
      },
    };
  }

  it("is drawn when it comes after its slot was given on, and the letter offers no retry any more", async () => {
    const page = letter();
    try {
      await vi.advanceTimersByTimeAsync(15_100);
      expect(page.reports.at(-1)).toBe(true);
      expect(page.queue.inFlight()).toBe(0);
      await page.bring("a", PICTURE);
      expect(page.src("a")).toBe(PICTURE);
      expect(page.reports.at(-1), "two are still missing").toBe(true);
      await page.bring("b", PICTURE);
      await page.bring("banner", PICTURE);
      expect(page.src("b")).toBe(PICTURE);
      expect(page.style()).toContain(PICTURE);
      expect(page.reports.at(-1)).toBe(false);
      expect(page.asked).toEqual(["banner", "a", "b"]);
    } finally {
      page.end();
    }
  });

  it("is drawn once when it comes while it is asked for again", async () => {
    const page = letter(1);
    try {
      // The third is asked for once the first is a minute old: two unanswered requests fill a line of one slot.
      await vi.advanceTimersByTimeAsync(59_000);
      expect(page.asked).toEqual(["banner", "a"]);
      await vi.advanceTimersByTimeAsync(17_000);
      page.queue.retry(document);
      expect(page.asked).toEqual(["banner", "a", "b", "banner"]);
      await page.bring("banner", PICTURE);
      await page.bring("b", PICTURE);
      expect(page.style()).toContain(PICTURE);
      expect(page.src("b")).toBe(PICTURE);
      await page.bring("banner", `${PICTURE}=`, 1);
      expect(page.style(), "a second answer was drawn over the first").not.toContain(`${PICTURE}=`);
      await page.bring("a", PICTURE);
      expect(page.queue.inFlight()).toBe(0);
      expect(page.asked.filter((one) => one === "b")).toHaveLength(1);
    } finally {
      page.end();
    }
  });

  it("stays out of a letter that was let go", async () => {
    const page = letter();
    try {
      await vi.advanceTimersByTimeAsync(15_100);
      page.queue.release(document);
      await page.bring("a", PICTURE);
      expect(page.src("a")).toBe("blank");
      expect(page.queue.inFlight()).toBe(0);
    } finally {
      page.end();
    }
  });

  it("keeps its waiting size when it is refused, and loses it when it comes", async () => {
    const page = letter();
    try {
      await page.bring("a", null);
      await page.bring("b", PICTURE);
      expect(page.flat()).toEqual([true, false]);
      page.queue.retry(document);
      await page.bring("a", PICTURE, 1);
      expect(page.flat()).toEqual([false, false]);
    } finally {
      page.end();
    }
  });

  it("is written into the letter's styles between the caller's own two steps", async () => {
    const page = letter();
    try {
      await page.bring("a", PICTURE);
      expect(page.writes).toEqual([]);
      await page.bring("banner", PICTURE);
      expect(page.writes).toEqual(["background:none", `background:url("${PICTURE}")`]);
    } finally {
      page.end();
    }
  });
});

it("a slow line holds twice the slots, closed letters' requests among them, and goes on with every answer", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const queue = createProxiedImageQueue(2);
  const answers: ((data: string | null) => void)[] = [];
  const open = () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const doc = frame.contentDocument!;
    for (let n = 0; n < 6; n += 1) {
      const img = doc.createElement("img");
      img.setAttribute(DEFERRED_SRC_ATTR, `${n}`);
      doc.body.append(img);
    }
    queue.admit(doc, undefined, () => new Promise((done) => answers.push(done)));
    return () => { queue.release(doc); frame.remove(); };
  };
  try {
    // Stepping through letters: each is closed before its first two pictures came.
    open()();
    open()();
    expect(answers).toHaveLength(4);
    const close = open();
    await vi.advanceTimersByTimeAsync(14_000);
    expect(answers, "a third letter was put on a line that is full").toHaveLength(4);
    answers[0]!(null);
    await vi.advanceTimersByTimeAsync(60);
    expect(answers, "an answer made no room for the open letter").toHaveLength(5);
    // What was never answered is given up after a minute.
    await vi.advanceTimersByTimeAsync(46_500);
    expect(answers.length).toBeGreaterThan(6);
    close();
    expect(queue.inFlight()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("the letter on the screen is served before the letters below and above it, mounted later or not", async () => {
  const queue = createProxiedImageQueue(1);
  const frames = [-900, 40, 900].map((top, letter) => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(new DOMRect(0, top, 600, 700));
    const doc = frame.contentDocument!;
    for (const [n, at] of [0, 1200].entries()) {
      const img = doc.createElement("img");
      img.setAttribute(DEFERRED_SRC_ATTR, `${letter}-${n}`);
      vi.spyOn(img, "getBoundingClientRect").mockReturnValue(new DOMRect(0, at, 600, 200));
      doc.body.append(img);
    }
    return frame;
  });
  const height = vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(800);
  const asked: string[] = [];
  try {
    for (const frame of frames) {
      queue.admit(frame.contentDocument, undefined, async (address) => {
        asked.push(address);
        return null;
      });
    }
    await vi.waitFor(() => expect(asked).toHaveLength(6), { timeout: 5_000 });
    expect(asked).toEqual(["0-1", "1-0", "1-1", "2-0", "2-1", "0-0"]);
  } finally {
    height.mockRestore();
    for (const frame of frames) frame.remove();
  }
});
