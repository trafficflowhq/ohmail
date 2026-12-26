import en from "../../messages/screener.en.json" with { type: "json" };
import de from "../../messages/screener.de.json" with { type: "json" };
import { describe, expect, it } from "vitest";

describe("correspondence chip wording", () => {
  it("does not claim who wrote first in English", () => {
    expect(en.screener.aiReasonChip.correspondent).toBe("You have been in contact before.");
  });

  it("does not claim who wrote first in German", () => {
    expect(de.screener.aiReasonChip.correspondent).toBe("Ihr hattet schon Kontakt.");
  });

  it("keeps the conversation chip unchanged in English", () => {
    expect(en.screener.aiReasonChip.conversation).toBe("This person replied in your conversation.");
  });

  it("keeps the conversation chip unchanged in German", () => {
    expect(de.screener.aiReasonChip.conversation).toBe(
      "Diese Person hat in deiner Unterhaltung geantwortet.",
    );
  });
});
