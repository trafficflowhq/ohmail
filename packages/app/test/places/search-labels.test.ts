import { expect, it } from "vitest";
import de from "../../messages/shared.de.json";
import en from "../../messages/shared.en.json";

it("quotes every list name in German and leaves English names unquoted", () => {
  for (const label of Object.values(de.quickFind.label)) expect(label).toMatch(/^In „.+“ suchen$/);
  for (const label of Object.values(en.quickFind.label)) expect(label).toMatch(/^Search [^„“”"]+$/);
});
