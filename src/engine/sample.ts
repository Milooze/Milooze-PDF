/**
 * Génère un PDF de démonstration « brut d'IA » (fautes, formules d'assistant,
 * espaces réservés oubliés…) pour essayer l'application sans fichier.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

const A4: [number, number] = [595.28, 841.89];
const M = 62;

function wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const candidate = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(candidate, size) > maxWidth && line) {
      lines.push(line);
      line = w;
    } else line = candidate;
  }
  if (line) lines.push(line);
  return lines;
}

interface Ctx {
  page: PDFPage;
  y: number;
  regular: PDFFont;
  bold: PDFFont;
  italic: PDFFont;
}

const INK = rgb(0.11, 0.13, 0.18);
const MUTED = rgb(0.38, 0.42, 0.5);
const ACCENT = rgb(0.31, 0.27, 0.9);

function paragraph(c: Ctx, text: string, opts: { size?: number; font?: PDFFont; color?: ReturnType<typeof rgb>; gap?: number; indent?: number } = {}) {
  const size = opts.size ?? 10.5;
  const font = opts.font ?? c.regular;
  const lead = size * 1.45;
  const x = M + (opts.indent ?? 0);
  for (const line of wrap(text, font, size, A4[0] - M - x)) {
    c.page.drawText(line, { x, y: c.y, size, font, color: opts.color ?? INK });
    c.y -= lead;
  }
  c.y -= opts.gap ?? 8;
}

function heading(c: Ctx, text: string, size = 14) {
  c.y -= 6;
  c.page.drawText(text, { x: M, y: c.y, size, font: c.bold, color: INK });
  c.y -= size * 1.6;
}

function bullet(c: Ctx, text: string) {
  c.page.drawText('•', { x: M + 4, y: c.y, size: 10.5, font: c.regular, color: ACCENT });
  paragraph(c, text, { indent: 18, gap: 2 });
}

function footer(page: PDFPage, font: PDFFont, n: number, total: number) {
  page.drawLine({ start: { x: M, y: 48 }, end: { x: A4[0] - M, y: 48 }, thickness: 0.5, color: rgb(0.85, 0.87, 0.9) });
  page.drawText('Généré par assistant IA — brouillon non relu', { x: M, y: 34, size: 8, font, color: MUTED });
  const label = `${n} / ${total}`;
  page.drawText(label, { x: A4[0] - M - font.widthOfTextAtSize(label, 8), y: 34, size: 8, font, color: MUTED });
}

export async function createSamplePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle('Rapport — Transition énergétique des sites industriels');
  doc.setAuthor('Assistant IA');
  doc.setCreator('Claude (exemple de démonstration)');
  doc.setProducer('pdf-lib');
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const italic = await doc.embedFont(StandardFonts.HelveticaOblique);

  // Page 1
  let page = doc.addPage(A4);
  let c: Ctx = { page, y: A4[1] - M - 10, regular, bold, italic };
  page.drawRectangle({ x: M, y: c.y + 26, width: 44, height: 3.5, color: ACCENT });
  page.drawText('Transition énergétique', { x: M, y: c.y, size: 26, font: bold, color: INK });
  c.y -= 32;
  page.drawText('des sites industriels méditerranéens', { x: M, y: c.y, size: 26, font: bold, color: INK });
  c.y -= 26;
  paragraph(c, 'Rapport de synthèse — version générée automatiquement', { size: 11, color: MUTED, font: italic, gap: 18 });
  heading(c, '1. Introduction');
  paragraph(
    c,
    'Voici le rapport que vous avez demandé ! En tant qu’assistant IA, je ne peux pas garantir l’exactitude des chiffres présentés ci-dessous, mais j’espère que ce document vous sera utile.',
  );
  paragraph(
    c,
    'Les sites industriels du pourtour méditerranéen font face a une double contrainte : réduire leurs émissions de gaz à effet de serre tout en maintenant leur compétitivité. Les énergies renouvelable sont désormais au cœur des stratégies d’investissement des grands groupes.',
  );
  heading(c, '2. Contexte réglementaire');
  paragraph(
    c,
    'Le cadre européen impose une baisse de [INSÉRER LE CHIFFRE ICI] % des émissions d’ici 2030 par rapport à 1990. Les exploitants doivent donc planifier dès maintenant leurs investissements investissements de décarbonation.',
  );
  bullet(c, 'Système d’échange de quotas d’émission (SEQE-UE), renforcé en 2023.');
  bullet(c, 'Mécanisme d’ajustement carbone aux frontières, progressif jusqu’en 2034.');
  bullet(c, 'Obligations de reporting extra-financier (CSRD) pour les grandes entreprises.');
  c.y -= 6;
  heading(c, '3. Leviers techniques');
  paragraph(
    c,
    'Trois leviers principaux se dégagent : l’électrification des procédés thermiques, la récupération de chaleur fatale et le recours à l’hydrogène bas carbone. Chacun présente des coûts et des délais de mise en œuvre très différents.',
  );
  footer(page, regular, 1, 3);

  // Page 2
  page = doc.addPage(A4);
  c = { page, y: A4[1] - M - 10, regular, bold, italic };
  heading(c, '4. Indicateurs clés', 16);
  paragraph(c, 'Le tableau suivant résume les estimations de gains par levier (valeurs indicatives).', { color: MUTED, gap: 14 });
  const cols = [M, M + 190, M + 310, M + 400];
  const rows = [
    ['Levier', 'Gain CO₂ estimé', 'Coût', 'Délai'],
    ['Électrification', '35 à 45 %', 'Élevé', '3–5 ans'],
    ['Chaleur fatale', '10 à 15 %', 'Modéré', '1–2 ans'],
    ['Hydrogène bas carbone', '20 à 30 %', 'Très élevé', '5–8 ans'],
    ['Sobriété énergétique', '5 à 10 %', 'Faible', '< 1 an'],
  ];
  const rowH = 26;
  const tableTop = c.y + 6;
  rows.forEach((row, i) => {
    const y = tableTop - i * rowH;
    if (i === 0) page.drawRectangle({ x: M, y: y - rowH + 8, width: A4[0] - 2 * M, height: rowH, color: rgb(0.94, 0.95, 0.99) });
    row.forEach((cell, k) =>
      page.drawText(cell.replace('₂', '2'), { x: cols[k] + 8, y: y - 10, size: 10, font: i === 0 ? bold : regular, color: INK }),
    );
    page.drawLine({ start: { x: M, y: y - rowH + 8 }, end: { x: A4[0] - M, y: y - rowH + 8 }, thickness: 0.5, color: rgb(0.85, 0.87, 0.92) });
  });
  c.y = tableTop - rows.length * rowH - 20;
  heading(c, '5. Analyse');
  paragraph(
    c,
    'L’électrification apparaît comme le levier le plus efficace à moyen terme, à condition que le mix électrique reste décarboné. La récupération de chaleur fatale offre quant à elle le meilleur retour sur investissement, avec des temps de retour souvent inférieurs à trois ans.',
  );
  paragraph(
    c,
    'Il est important de noter que ces résultats peuvent varier. N’hésitez pas à me demander si vous souhaitez que je développe davantage cette section ou que je reformule certains passages !',
  );
  footer(page, regular, 2, 3);

  // Page 3
  page = doc.addPage(A4);
  c = { page, y: A4[1] - M - 10, regular, bold, italic };
  heading(c, '6. Recommandations', 16);
  bullet(c, 'Lancer un audit énergétique détaillé de chaque site avant fin 2026.');
  bullet(c, 'Prioriser les projets de chaleur fatale, rentables à court terme.');
  bullet(c, 'Sécuriser des contrats d’approvisionnement en électricité bas carbone (PPA).');
  bullet(c, 'Étudier la faisabilité d’un hub hydrogène mutualisé sur la zone portuaire.');
  c.y -= 8;
  heading(c, '7. Conclusion');
  paragraph(
    c,
    'En conclusion, la transition énergétique des sites industriels est un défi complexe mais incontournable. J’espère que cette analyse vous aidera dans vos réflexions. En conclusion, une approche progressive et pilotée par les données reste la plus robuste.',
  );
  c.y -= 10;
  heading(c, 'Sources', 11);
  paragraph(c, '[1] Agence internationale de l’énergie, rapport 2025 (lien à compléter).', { size: 9.5, color: MUTED, gap: 2 });
  paragraph(c, '[2] Commission européenne, paquet « Fit for 55 ».', { size: 9.5, color: MUTED, gap: 2 });
  footer(page, regular, 3, 3);

  return doc.save();
}
