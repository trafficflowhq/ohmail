import { describe, expect, it, vi } from "vitest";
import { pictureShelf } from "../../src/reader/picture-shelf.js";

const picture = (letter: string, length = 10): string => letter.repeat(length);

describe("the pictures a mailbox has already brought", () => {
  it("brings a picture once: the letter opened again is given the one kept", async () => {
    const shelf = pictureShelf();
    const load = vi.fn(async () => picture("a"));
    expect(await shelf.take("letter", "one", load)).toBe(picture("a"));
    expect(await shelf.take("letter", "one", load)).toBe(picture("a"));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("asks once for a picture that stands in several places of a letter", async () => {
    const shelf = pictureShelf();
    let answer!: (brought: string) => void;
    const load = vi.fn(
      () =>
        new Promise<string | null>((done) => {
          answer = done;
        }),
    );
    const three = Promise.all([
      shelf.take("letter", "line", load),
      shelf.take("letter", "line", load),
      shelf.take("letter", "line", load),
    ]);
    answer(picture("l"));
    expect(await three).toEqual([picture("l"), picture("l"), picture("l")]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("keeps no refusal and no failure: the next one asks again", async () => {
    const shelf = pictureShelf();
    const load = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("the bridge closed"))
      .mockResolvedValueOnce(picture("a"));
    expect(await shelf.take("letter", "one", load)).toBeNull();
    await expect(shelf.take("letter", "one", load)).rejects.toThrow("the bridge closed");
    expect(await shelf.take("letter", "one", load)).toBe(picture("a"));
  });

  it("does not wait for a request that never answers", async () => {
    const shelf = pictureShelf();
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    try {
      const hangs = vi.fn(() => new Promise<string | null>(() => undefined));
      void shelf.take("letter", "one", hangs);
      now.mockReturnValue(14_000);
      void shelf.take("letter", "one", hangs);
      expect(hangs).toHaveBeenCalledTimes(1);
      now.mockReturnValue(16_000);
      expect(await shelf.take("letter", "one", async () => picture("a"))).toBe(picture("a"));
    } finally {
      now.mockRestore();
    }
  });

  it("holds what fits, and lets the longest unused go first", async () => {
    const shelf = pictureShelf(30);
    const load = vi.fn(async (name: string) => picture(name));
    const take = (name: string) => shelf.take(name, name, () => load(name));
    for (const name of ["a", "b", "c", "a", "d"]) await take(name);
    load.mockClear();
    await take("a");
    await take("d");
    expect(load, "one in use was let go").not.toHaveBeenCalled();
    await take("b");
    expect(load.mock.calls).toEqual([["b"]]);
    // One larger than the whole shelf is handed on and never kept.
    const large = vi.fn(async () => picture("x", 31));
    await shelf.take("letter", "x", large);
    await shelf.take("letter", "x", large);
    expect(large).toHaveBeenCalledTimes(2);
  });

  it("a letter larger than the shelf finds again what it kept first", async () => {
    const shelf = pictureShelf(30);
    const load = vi.fn(async (name: string) => picture(name));
    const open = async (letter: string, names: string[]): Promise<string[]> => {
      load.mockClear();
      for (const name of names) await shelf.take(letter, `${letter}/${name}`, () => load(name));
      return load.mock.calls.map(([name]) => name);
    };
    await open("old", ["x", "y"]);
    expect(await open("album", ["a", "b", "c", "d", "e"])).toEqual(["a", "b", "c", "d", "e"]);
    expect(await open("album", ["a", "b", "c", "d", "e"])).toEqual(["d", "e"]);
    expect(await open("old", ["x", "y"]), "the letter before it gave way").toEqual(["x", "y"]);
  });
});
