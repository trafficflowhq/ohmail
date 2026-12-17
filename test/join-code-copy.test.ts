import { expect, it } from "vitest";
import shared from "../packages/app/messages/doors.de.json";
import web from "../apps/webapp/messages/de.json";

it("keeps the German signup code prompt informal in both catalogues", () => {
  for (const words of [shared, web]) {
    expect.soft(words.join.codeIs).toBe("Dein Code lautet <blank></blank>.");
  }
});
