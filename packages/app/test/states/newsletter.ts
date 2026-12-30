/** The two alternatives of a shop mailing. A wide card inside a fluid wrapper; `plain` names no colour of its own. */
export function newsletter(plain = false) {
  const link = "https://post.example/view?edition=winter&item=" + "abcdef0123456789".repeat(80);
  const text = [
    `Klicke [hier](${link}), um die Winterpost zu lesen.`,
    `Zum Sortiment: ${link}&page=2`,
    `Angebote   [Keramik](${link}&page=3)\nKontakt   ${link}&page=4`,
  ].join("\n\n");
  const cards = Array.from(
    { length: 85 },
    (_, i) =>
      `<tr><td style="padding:24px;font:28px Georgia">
       <img src="https://pictures.example/cup-${i}.jpg" width="160" height="100" alt="Steinzeug">
       <a href="${link}&amp;cup=${i}">Wintertasse ${i + 1}</a>
     </td></tr>`,
  );
  const html = `<table width="100%"><tr><td align="center">
    <table width="960" style="width:960px;min-width:960px${plain ? "" : ";background:#fff8ef;color:#253c40"}">
      <tr><td style="padding:32px;font:44px Georgia">Winterpost</td></tr>
      ${cards.join("")}
    </table></td></tr></table>`;
  return { text, html, link };
}
