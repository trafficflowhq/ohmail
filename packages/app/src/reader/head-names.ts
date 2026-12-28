export { firstNames } from "@ohmail/app-logic/text/first-name";
import { correspondentName } from "@ohmail/app-logic/text/format";
import { displayAddress } from "@ohmail/app-logic/text/idn";

/** A person as the details print them: the name and the whole address, or the address alone. */
export const whole = (p: { name: string | null; address: string }): string => {
  const name = correspondentName(p);
  const readable = displayAddress(p.address);
  return !name || displayAddress(name) === readable ? readable : `${name} ${readable}`;
};
