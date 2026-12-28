import { describe, expect, it } from "vitest";
import { campaignMail } from "../src/campaign-mail.js";

const base = {
  fromAddress: "news@example.org",
  text: "Jetzt spenden",
  headers: { bulk: true, listUnsubscribe: false, autoSubmitted: false, attachments: false },
};

describe("booking confirmation umlaut spellings", () => {
  it("reads Buchungsbestaetigung as a receipt despite the appeal", () => {
    expect(campaignMail({ ...base, subject: "Buchungsbestaetigung" })).toBe("receipt");
  });

  it("reads Terminbestaetigung as a service notice despite the appeal", () => {
    expect(campaignMail({ ...base, subject: "Terminbestaetigung" })).toBe("service");
  });

  it("keeps an appeal-only letter as appeal", () => {
    expect(campaignMail({ ...base, subject: "Sommerfest" })).toBe("appeal");
  });
});