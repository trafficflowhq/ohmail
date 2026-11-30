import { isCalendarFragment } from "@ohmail/app/frame";

/** The public ohcal page for an anonymous managed-cloud calendar entry. */
export const CALENDAR_LANDING = "https://ohmail.app/ohcal";
/** The landing site's sign-in link, which returns to the calendar after authentication. */
export const CALENDAR_SIGN_IN = "https://ohmail.app/login?next=cal";

export function shouldRedirectCalendarEntry(input: {
  managedCloud: boolean;
  fragment: string;
  owner: string | null;
}): boolean {
  return input.managedCloud && input.owner === null && isCalendarFragment(input.fragment);
}
