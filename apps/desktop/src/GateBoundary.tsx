/** Draws the reload notice when a render throws before the desktop can open. */
import { Component, type ReactNode } from "react";

import { DOOR_COPY } from "./door-copy.js";
import { GateNotice } from "./GateNotice.js";

/** React's default handlers can send exception text and stacks to the console. */
export const desktopRootErrors = {
  onCaughtError: () => console.error("ohmail: the window could not draw"),
  onUncaughtError: () => console.error("ohmail: the window stopped rendering"),
  onRecoverableError: () => console.warn("ohmail: the window recovered from a render error"),
};

interface Props {
  children: ReactNode;
  /** Overridable so a test can assert the recovery without reloading its own runner. */
  reload?: () => void;
}

interface State {
  failed: boolean;
}

export class GateBoundary extends Component<Props, State> {
  override state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <GateNotice
        reason={DOOR_COPY.gateReload}
        actionLabel={DOOR_COPY.reload}
        onAction={this.props.reload ?? (() => location.reload())}
      />
    );
  }
}
