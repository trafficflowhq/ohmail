import { createRoot } from "react-dom/client";
import { Button, Icon } from "../../src/base/index.js";
import { MessageHead, Row } from "../../src/mail/index.js";
import { RecipientChip } from "../../src/mail/Editor/RecipientChip.js";

const de = document.documentElement.lang === "de";
const address = ["lea", "post.example"].join("@");
const name = "Lea Winter";
const subject = de ? "Am See" : "By the lake";
const mark = de ? "Bestätigungscode" : "Verification code";
const noop = () => {};
function row(place: string, selected = false) {
  const screening = place === "screener";
  const news = place === "news";
  return (
    <Row
      who={news ? "Daily Post" : name}
      address={address}
      people={[{ name, address }]}
      subject={subject}
      preview={de ? "Der erste Entwurf ist fertig." : "The first draft is ready."}
      when="10:31"
      onWhen={noop}
      open={selected}
      stream={news}
      listing={{ name: subject, selected }}
      keepAddressDomain={screening}
      quick={screening ? undefined : { label: de ? "Erledigt" : "Done", icon: "check", onPress: noop }}
      place={
        screening
          ? {
              word: "Ohbox",
              accept: { label: "Ohbox" },
              choose: { label: de ? "Auswählen" : "Choose" },
              choices: [
                {
                  word: "Ohbox",
                  label: "Ohbox",
                  icon: "check",
                  suggested: true,
                  shortcut: "o",
                  onPress: noop,
                },
              ],
            }
          : undefined
      }
    />
  );
}
createRoot(document.getElementById("parts")!).render(
  <>
    {["ohbox", "news", "screener"].map((place) => (
      <section key={place} id={place}>
        {row(place)}
        {place !== "screener" && row(place, true)}
      </section>
    ))}
    <div id="reader">
      <MessageHead
        sender={{ name, address }}
        stamp={{ when: "10:31", full: false, title: "10:31" }}
        menu={{ label: de ? "Mehr" : "More" }}
        delivery={<span className="oh-badge">{de ? "Arbeit" : "Work"}</span>}
        marks={[
          {
            text: mark,
            content: (
              <>
                <Icon name="shield" size={16} /> {mark}{" "}
                <Button kind="quiet" size="s" onPress={noop}>
                  {de ? "Code kopieren" : "Copy code"}
                </Button>
              </>
            ),
          },
        ]}
      />
    </div>
    <div className="oh-recipients">
      <div className="oh-recipients-flow">
        <RecipientChip
          person={{ name, address, id: "lea", remove: de ? "Entfernen" : "Remove" }}
          onRemove={noop}
        />
      </div>
    </div>
  </>,
);
