/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { folderDropped, useLetterFiles } from "../../src/write/files.js";

const flush = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

describe("letter file quality changes", () => {
  it("holds sending while an attached picture is being re-encoded", async () => {
    let release: (() => void) | undefined;
    const pictures = {
      level: () => "original" as const,
      setLevel: vi.fn(),
      compress: vi.fn(async (file: Blob, level: string) => {
        if (level === "low") {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          return { blob: new Blob(["small"], { type: "image/jpeg" }), contentType: "image/jpeg" };
        }
        return { blob: file, contentType: file.type };
      }),
    };
    let list: readonly { filename: string; contentType: string; contentBase64: string }[] = [];
    const h = renderHook(() =>
      useLetterFiles({
        list,
        now: () => list,
        onList: (next) => {
          list = next;
          h.rerender();
        },
        cap: 10_000,
        pictures,
      }),
    );

    await act(async () => {
      await h.result.current.add([new File(["original"], "photo.jpg", { type: "image/jpeg" })]);
    });
    expect(h.result.current.attaching).toEqual([]);

    act(() => h.result.current.setLevel("low"));
    expect(h.result.current.attaching).toEqual(["photo.jpg"]);

    release?.();
    await waitFor(() => expect(h.result.current.attaching).toEqual([]));
    expect(list[0]?.contentBase64).toBe("c21hbGw=");
  });
});

it("names a folder let go over the letter, attaches nothing for it, and takes the files beside it", async () => {
  let list: readonly { filename: string; contentType: string; contentBase64: string }[] = [];
  const h = renderHook(() =>
    useLetterFiles({
      list,
      now: () => list,
      onList: (next) => {
        list = next;
        h.rerender();
      },
      cap: 10_000,
      pictures: "none",
    }),
  );
  await act(async () => {
    await h.result.current.add([
      new File(["one"], "notes.txt", { type: "text/plain" }),
      folderDropped("Photos"),
    ]);
  });
  expect(list.map((file) => file.filename)).toEqual(["notes.txt"]);
  expect(h.result.current.notes).toMatchObject({ folders: ["Photos"], unreadable: [], refusedNames: [] });
});
