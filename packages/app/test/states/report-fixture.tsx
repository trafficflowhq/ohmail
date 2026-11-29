import { useEffect } from "react";
import { useReport } from "../../src/frame/commands.js";

export function FixtureReport({ undoTitle }: { undoTitle?: string }) {
  const report = useReport();
  useEffect(() => {
    if (undoTitle) {
      report(undoTitle, {
        action: "Undo",
        actionUntilPressed: true,
        onAction: () => {
          document.body.dataset.undone = "yes";
        },
      });
    } else {
      report("A message from a tab that closed unexpectedly is back in Compose.", {
        action: "Restore draft",
        onAction: () => {},
      });
    }
  }, [report, undoTitle]);
  return null;
}
