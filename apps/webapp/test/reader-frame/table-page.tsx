import { createRoot } from "react-dom/client";
import { ActionPanel, Message, Sheet } from "@ohmail/ui/mail";
import { letterBody as Letter } from "@ohmail/app/reader/body";
import { TextProvider, type Messages } from "@ohmail/app/text";
import { letterPictures } from "@ohmail/app-logic/reader";
import "../../../../packages/tokens/src/tokens.css";
import "../../../../packages/tokens/src/faces.css";
import "@ohmail/tokens/design/fonts.css";
import "@ohmail/ui/base";
import "@ohmail/tokens/design.css";
import "../../../../packages/ui/src/composites/message.css";
import "../../../../packages/app/src/frame/seam.generated.css";
import "../../../../packages/app/src/reader/column.css";
import en from "../../messages/en.json" with { type: "json" };

const noop = () => {};
const foot = <ActionPanel label="Message" items={[
  { id: "reply", label: "Reply", kind: "ink" },
  { id: "archive", label: "Archive" },
  { id: "later", label: "Later" },
]} />;
const messages = { mailBody: en.mailBody, bodyText: en.bodyText } as Messages;
const root = createRoot(document.getElementById("root")!);
let serial = 0;

Object.assign(window, {
  readLetter(html: string, scheme: "light" | "dark") {
    const id = String(++serial);
    const phone = innerWidth < 600;
    Object.assign(document.documentElement.dataset, {
      device: phone ? "phone" : "desktop", touch: phone ? "1" : "0", face: "paper", scheme, theme: scheme,
    });
    root.render(
      <TextProvider locale="en" messages={messages} timeZone="UTC">
        <div key={id} className="rd-column" data-read-column="" data-reader-actions="">
          <Sheet kind="reading" label="Reading" foot={foot} flushFoot manualScrollAnchor>
            <div className="rd-letter" aria-current="true">
              <Message head={null}>
                <div data-read-body="">
                  <Letter
                    {...letterPictures({ id, folder: "INBOX" }, false, "none", "none", true, true)}
                    messageId={id}
                    text="The text alternative."
                    html={html}
                    subject="Programme"
                    owner={null}
                    scheme={scheme}
                    onBodyLayout={noop}
                    onNotice={noop}
                    onControls={noop}
                  />
                </div>
              </Message>
            </div>
          </Sheet>
        </div>
      </TextProvider>,
    );
  },
});
