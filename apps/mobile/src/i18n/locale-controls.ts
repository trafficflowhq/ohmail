import { createContext, useContext } from "react";
import type { AppLocale } from "./locale";

export interface LocaleControls {
  locale: AppLocale;
  locales: readonly AppLocale[];
  chosen: AppLocale | null;
  setLocale: (next: AppLocale | null) => Promise<void>;
  busy: boolean;
}

export const LocaleContext = createContext<LocaleControls | null>(null);

export function useLocaleControls(): LocaleControls | null {
  return useContext(LocaleContext);
}
