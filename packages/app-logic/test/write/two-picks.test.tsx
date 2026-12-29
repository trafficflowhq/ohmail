/** @vitest-environment jsdom */
/* Changes of a letter's files that meet before the screen has drawn the first of them: each starts from the newest
   list, so none undoes another. */
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ComposeAttachment } from "@ohmail/wire";
import { useLetterFiles, type DroppedFile } from "../../src/write/files.js";

const kept = (filename: string, contentBase64 = "b2xk"): ComposeAttachment => ({
  filename,
  contentType: "application/pdf",
  contentBase64,
});

/** Pictures that become "low" at the low level, after `wait`. */
const shrinking = (wait: () => Promise<void> = async () => {}) => ({
  level: () => "original" as const,
  setLevel: () => {},
  compress: async (file: Blob, level: string) => {
    if (level !== "low") return { blob: file, contentType: file.type };
    await wait();
    return { blob: new Blob(["low"], { type: "image/jpeg" }), contentType: "image/jpeg" };
  },
});

/** A letter whose screen draws only when a test says so. */
function letter(
  start: readonly ComposeAttachment[] = [],
  cap = 10_000,
  pictures: Parameters<typeof useLetterFiles>[0]["pictures"] = "none",
) {
  let locked = false;
  let list = start;
  let handed = start;
  let epoch = 0;
  const h = renderHook(() =>
    useLetterFiles({
      list,
      now: () => handed,
      onList: (next) => {
        if (!locked) handed = next;
      },
      cap,
      pictures,
      letterEpochNow: () => epoch,
    }),
  );
  const names = () => handed.map((a) => a.filename);
  return {
    names,
    notes: () => h.result.current.notes,
    bytes: () => handed.map((a) => a.contentBase64),
    attaching: () => h.result.current.attaching,
    quality: (level: "low" | "original") => act(async () => h.result.current.setLevel(level)),
    /** A letter that takes no change now, as while it goes. */
    lock: (on: boolean) => {
      locked = on;
    },
    remove: (at: number) => act(() => h.result.current.remove(at)),
    /** The screen draws the list last handed back, or another one. */
    draw: (next = handed) => {
      list = handed = next;
      act(() => h.rerender());
    },
    leave: (next: readonly ComposeAttachment[]) => {
      epoch += 1;
      list = handed = next;
      act(() => h.rerender());
    },
    drop: (files: Promise<readonly DroppedFile[] | null>) => {
      let done!: Promise<void>;
      act(() => {
        done = h.result.current.add(() => files);
      });
      return done;
    },
    /** A pick whose bytes arrive when `land` is called. */
    async pick(name: string, body: string, type = "application/octet-stream") {
      let release = (): void => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const file: DroppedFile = {
        name,
        size: body.length,
        type,
        state: "ok",
        read: async () => {
          await gate;
          return new File([body], name, { type });
        },
      };
      let done!: Promise<void>;
      await act(async () => {
        done = h.result.current.add(async () => [file]);
      });
      return {
        land: () =>
          act(async () => {
            release();
            await done;
          }),
      };
    },
  };
}

describe("changes of a letter's files that meet", () => {
  it("keeps every file of three picks, in the order they were read", async () => {
    const it = letter();
    const slow = await it.pick("report.pdf", "hello");
    const next = await it.pick("photo.png", "world!");
    const last = await it.pick("notes.txt", "third");
    await next.land();
    await slow.land();
    await last.land();
    expect(it.names()).toEqual(["photo.png", "report.pdf", "notes.txt"]);
    it.draw();
    expect(it.names()).toEqual(["photo.png", "report.pdf", "notes.txt"]);
  });

  it("leaves a file off that was taken off while another was being read", async () => {
    const it = letter([kept("old.pdf"), kept("plan.pdf", "cGxhbg==")]);
    const slow = await it.pick("report.pdf", "hello");
    it.remove(0);
    await slow.land();
    expect(it.names()).toEqual(["plan.pdf", "report.pdf"]);
  });

  it("takes off the file that was pressed, with another landed and not yet drawn", async () => {
    const it = letter([kept("old.pdf"), kept("plan.pdf", "cGxhbg==")]);
    await (await it.pick("report.pdf", "hello")).land();
    it.remove(1);
    it.remove(0);
    expect(it.names()).toEqual(["report.pdf"]);
  });

  it("refuses the second of two files that only fit alone", async () => {
    const it = letter([], 8);
    const slow = await it.pick("report.pdf", "hello");
    await (await it.pick("photo.png", "world!")).land();
    await slow.land();
    expect(it.names()).toEqual(["photo.png"]);
    expect(it.notes()).toMatchObject({ refusedAt: 8, refusedNames: ["report.pdf"] });
  });

  it("still says what was refused after the pick beside it has landed, and is quiet at the next", async () => {
    const it = letter([], 8);
    const slow = await it.pick("report.pdf", "hello");
    await (await it.pick("film.mov", "far too long")).land();
    expect(it.notes().refusedNames).toEqual(["film.mov"]);
    await slow.land();
    expect(it.names()).toEqual(["report.pdf"]);
    expect(it.notes().refusedNames).toEqual(["film.mov"]);
    it.draw();
    await (await it.pick("a.txt", "a")).land();
    expect(it.notes().refusedNames).toEqual([]);
  });

  it("starts from the files of another window once they are drawn", async () => {
    const it = letter();
    await (await it.pick("report.pdf", "hello")).land();
    it.draw([kept("elsewhere.pdf")]);
    await (await it.pick("photo.png", "world!")).land();
    expect(it.names()).toEqual(["elsewhere.pdf", "photo.png"]);
  });

  it("brings back no file the letter did not take", async () => {
    const it = letter([kept("old.pdf")]);
    const slow = await it.pick("report.pdf", "hello");
    it.lock(true);
    await slow.land();
    it.lock(false);
    await (await it.pick("photo.png", "world!")).land();
    expect(it.names()).toEqual(["old.pdf", "photo.png"]);
  });

  it("takes off the picture that was pressed, shrunk since the screen drew it", async () => {
    const it = letter([], 10_000, shrinking());
    await (await it.pick("photo.jpg", "a picture", "image/jpeg")).land();
    it.draw();
    await it.quality("low");
    await waitFor(() => expect(it.bytes()).toEqual([btoa("low")]));
    it.remove(0);
    expect(it.names()).toEqual([]);
  });

  it("holds Send until a picture is at the quality chosen while it was read", async () => {
    let shrunk = (): void => {};
    const it = letter(
      [],
      10_000,
      shrinking(() => new Promise((resolve) => (shrunk = resolve))),
    );
    const slow = await it.pick("photo.jpg", "a picture", "image/jpeg");
    await it.quality("low");
    const landed = slow.land();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(it.attaching()).toEqual(["photo.jpg"]);
    shrunk();
    await landed;
    expect(it.attaching()).toEqual([]);
    expect(it.bytes()).toEqual([btoa("low")]);
  });

  it("keeps what was refused through a folder still being looked through", async () => {
    const it = letter([], 8);
    let found = (_: readonly DroppedFile[] | null): void => {};
    const folder = it.drop(new Promise((resolve) => (found = resolve)));
    await (await it.pick("film.mov", "far too long")).land();
    await act(async () => {
      found(null);
      await folder;
    });
    expect(it.notes().refusedNames).toEqual(["film.mov"]);
  });

  it("takes neither a file nor a word of the letter before into the next one", async () => {
    const it = letter([], 8);
    const slow = await it.pick("report.pdf", "hello");
    await (await it.pick("film.mov", "far too long")).land();
    it.leave([kept("other.pdf", "bw==")]);
    expect(it.notes().refusedNames).toEqual([]);
    await (await it.pick("a.txt", "a")).land();
    await slow.land();
    expect(it.names()).toEqual(["other.pdf", "a.txt"]);
    expect(it.notes().refusedNames).toEqual([]);
  });
});
