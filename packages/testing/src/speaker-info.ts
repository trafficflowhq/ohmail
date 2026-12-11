const page = [
  "BT /F 20 Tf 54 726 Td (Speaker information) Tj",
  "/F 12 Tf 0 -32 Td (Wabi-sabi for web people) Tj",
  "0 -24 Td (Saturday at 11:00 in the main hall.) Tj",
  "0 -24 Td (The speaker dinner is on Friday.) Tj ET",
].join("\n");

// A complete one-page PDF generated in the demo, sized like the letter's attachment.
function makeSpeakerInfoPdf(): string {
  const stream = page.padEnd(1_199_400, " ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  return (
    pdf +
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`
  );
}

export const speakerInfoPdf = makeSpeakerInfoPdf();
