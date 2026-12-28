/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { useFolderMoveWords } from "../../src/folder/index.js";
import folderDe from "../../messages/folder.de.json" with { type: "json" };
import folderEn from "../../messages/folder.en.json" with { type: "json" };

afterEach(() => cleanup());

describe("the words a move reports in the language on screen when it finishes", () => {
  const world = { lang: "en" as "en" | "de" };

  function Wrapper({ children }: { children: ReactNode }) {
    const messages: Messages = world.lang === "en" ? folderEn : folderDe;
    return (
      <TextProvider locale={world.lang} messages={messages} timeZone="UTC">
        {children}
      </TextProvider>
    );
  }

  it("says a finished move in the English on screen when the press began", () => {
    world.lang = "en";
    const { result } = renderHook(() => useFolderMoveWords(), { wrapper: Wrapper });
    expect(result.current.moved("Trips")).toBe("Moved to Trips.");
  });

  it("says a held result in German after a rerender into German, without a remount", () => {
    world.lang = "en";
    const { result, rerender } = renderHook(() => useFolderMoveWords(), { wrapper: Wrapper });
    const first = result.current;
    expect(first.moved("Trips")).toBe("Moved to Trips.");

    world.lang = "de";
    rerender();

    expect(first.moved("Trips")).toBe("Verschoben: Trips.");
    expect(first.queued(null)).toBe("Wartet auf das ohmail, das dieses Postfach organisiert.");
  });
});
