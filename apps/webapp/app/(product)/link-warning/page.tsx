import { getTranslations } from "next-intl/server";
import { LinkWarning } from "./warning";

async function warningCopy(locale: "en" | "de") {
  const t = await getTranslations({ locale, namespace: "mailBody" });
  return {
    linkAskTitle: t("linkAskTitle"),
    linkAskElsewhere: t("linkAskElsewhere"),
    linkAskGoes: t.raw("linkAskGoes") as string,
    linkAskOpen: t.raw("linkAskOpen") as string,
    linkAskStay: t("linkAskStay"),
    linkAskGone: t("linkAskGone"),
  };
}

export default async function LinkWarningPage() {
  const [en, de] = await Promise.all([warningCopy("en"), warningCopy("de")]);
  return <LinkWarning copy={{ en, de }} />;
}
