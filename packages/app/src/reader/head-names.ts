export { firstNames } from "@ohmail/app-logic/text/first-name";
import { correspondentName } from "@ohmail/app-logic/text/format";

/** A person as the details print them: the name and the whole address, or the address alone. */
export const whole = (p: { name: string | null; address: string }): string => {
  const name = correspondentName(p);
  return name ? `${name} ${p.address}` : p.address;
};
