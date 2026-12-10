/* The page of `letter-paper-in-a-browser.test.ts`: one opened stream card (the kit's `Message`, its clip open, the
 * Collapse control under the letter) holding a designed letter in the real `MessageBody`, on the reading ground.
 * Bundled by the test; nothing here is product code. */
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { MessageBody } from "../../../../packages/letter-body/src/MessageBody";
import { Message } from "../../../../packages/ui/src/mail/Reading/Message";

function openCard(html: string | null, width: number, unread: boolean, text = "Text version"): void {
  const ground = document.createElement("div");
  ground.className = "ground";
  ground.style.cssText = `width:${width}px;padding:24px;background:var(--ground);box-sizing:border-box`;
  document.body.replaceChildren(ground);
  flushSync(() =>
    createRoot(ground).render(
      <Message
        unread={unread}
        head={<h2 className="oh-text oh-display oh-message-subject">Confirm your address for ohmail</h2>}
        clip={{ open: true, word: "Collapse" }}
      >
        <div className="oh-message-body">
          <MessageBody owner={null} html={html} text={text} look="reader" fitDesign remoteLoaded />
        </div>
      </Message>,
    ),
  );
}

(window as unknown as { rig: unknown }).rig = { openCard };
