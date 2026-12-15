import { useContext, useState } from "react";
import { Clipboard, TextInput } from "react-native";
import { Copy } from "../copy";
import { BrowserCodeContext } from "../net/connection";
import { useTheme } from "../theme";
import { Button, Txt } from "./base";
import { Sheet } from "./Sheet";

export function BrowserCodeSheet() {
  const prompt = useContext(BrowserCodeContext);
  if (!prompt) return null;
  return <CodeEntry incorrect={prompt.incorrect} answer={prompt.answer} />;
}

function CodeEntry({ incorrect, answer }: { incorrect: boolean; answer: (code: string | null) => void }) {
  const [code, setCode] = useState("");
  const [pasteFailed, setPasteFailed] = useState(false);
  const paste = async () => {
    const text = await Clipboard.getString().catch(() => "");
    if (!/^\d{6}$/.test(text)) { setPasteFailed(true); return; }
    setPasteFailed(false);
    setCode(text);
  };
  const t = useTheme();
  return (
    <Sheet open avoidKeyboard label={Copy.signInBrowserCode} onClose={() => answer(null)}>
      <Txt>{Copy.signInBrowserCode}</Txt>
      {incorrect && <Txt accessibilityRole="alert">{Copy.signInBrowserRetry}</Txt>}
      <TextInput
        accessibilityLabel={Copy.signInBrowserCode}
        autoFocus autoComplete="off" keyboardType="number-pad" maxLength={6}
        disableFullscreenUI keyboardAppearance={t.scheme}
        maxFontSizeMultiplier={t.textCap}
        style={[t.type.body, { color: t.c.ink, minHeight: t.hit, textAlign: "center" }]}
        value={code} onChangeText={text => { setPasteFailed(false); setCode(text.replace(/\D/g, "")); }}
      />
      <Button label={Copy.signInBrowserPaste} variant="plain" onPress={() => void paste()} />
      {pasteFailed && <Txt accessibilityRole="alert">{Copy.signInPasteFailed}</Txt>}
      <Button label={Copy.signInBrowserVerify} variant="solid" disabled={code.length !== 6}
        onPress={() => { setCode(""); answer(code); }} />
    </Sheet>
  );
}
