import { useOpenLayer } from "@ohmail/ui/base";
import type { HeldEdge, RangeActs, RangeInput } from "@ohmail/app-logic/calendar";
import { AgendaView } from "../agenda/index.js";
import { useFrame } from "../frame/commands.js";
import type { CalendarPanelProps, PaneProps } from "../frame/contract.js";
import { NONE } from "../host/index.js";
import type { Where } from "./where.js";

export function CalendarPanels({
  where,
  route,
  plan,
  keysHere,
  input,
  acts,
  edge,
  onClose,
  onAgendaRow,
  agendaPanel,
  compact,
}: PaneProps & {
  where: Where;
  agendaPanel: { visible: boolean; compact: boolean; toggle: () => void };
  input: RangeInput;
  acts: RangeActs;
  edge: HeldEdge;
  onClose: () => void;
  compact?: CalendarPanelProps["compact"];
  onAgendaRow: (id: string, day: string) => void;
}) {
  const frame = useFrame();
  const entry = frame.host.features.calendar;
  const Invitations = entry === NONE ? NONE : entry.panels.invitations;
  const guestPanel = route.words.panel === "invitations" && Invitations !== NONE;
  /* The empty panel stands over the week: on a phone Back closes it before the host leaves the place. */
  useOpenLayer(
    guestPanel && frame.host.signals.back !== NONE && plan.device === "phone" && route.open === null,
    onClose,
  );
  if (guestPanel) {
    const panel = (
      <Invitations route={route} plan={plan} keysHere={false} onClose={onClose} compact={compact} />
    );
    return <div className={plan.device === "phone" ? "cal-invitations" : "cal-body-panel"}>{panel}</div>;
  }
  if (!agendaPanel.visible || where.place === "agenda") return null;
  return (
    <div
      className="cal-body-panel"
      data-agenda-panel=""
      data-compact-agenda={agendaPanel.compact || undefined}
    >
      <AgendaView
        input={input}
        acts={acts}
        edge={edge}
        from={where.agenda.first}
        days={where.agenda.days}
        onMore={where.agenda.more}
        onClose={agendaPanel.toggle}
        onRow={onAgendaRow}
        keysHere={keysHere && route.open === null}
      />
    </div>
  );
}
