import { Empty } from "@ohmail/ui/base";
import { useFrame } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useText } from "../text/index.js";

/** The mailbox's own Junk, whose letters are read on the Screener's Spam shelf: one press away where the host has it. */
export function JunkElsewhere() {
  const t = useText("folder");
  const { commands, host } = useFrame();
  if (host.wires.junk === NONE) return <Empty label={t("emptyTitle")} announceLabel />;
  const open = () => commands.go({ place: "screener", sub: "spam" });
  return <Empty label={t("spamElsewhere")} act={{ label: t("openSpam"), onPress: open }} announceLabel />;
}
