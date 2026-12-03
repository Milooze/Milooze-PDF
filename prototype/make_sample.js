// Génère un PDF "réaliste" (polices embarquées en sous-ensemble, crénage,
// fonds colorés, couleurs, gras/italique) via Chromium, comme le ferait Word/Chrome.
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(`
  <html><head><style>
    body { margin: 0; font-family: 'Carlito'; }
    .band { background: #1e3a8a; color: #fde68a; padding: 24px 40px; }
    .band h1 { margin: 0; font-size: 30px; font-weight: 700; letter-spacing: 1px; }
    .content { padding: 24px 40px; }
    .serif { font-family: 'DejaVu Serif'; font-size: 13px; color: #333; line-height: 1.5; }
    .box { background: #fef3c7; border: 1px solid #f59e0b; padding: 10px; margin-top: 12px;
           font-family: 'Liberation Sans'; font-size: 14px; color: #b91c1c; }
    .total { font-size: 22px; font-weight: 700; color: #065f46; margin-top: 16px; }
    .small { font-family: 'Inter'; font-size: 9px; color: #6b7280; font-style: italic; }
  </style></head><body>
    <div class="band"><h1>FACTURE N° 2026-0142</h1></div>
    <div class="content">
      <p class="serif">Client : Société Dupont &amp; Fils — 12 rue de la Paix, 75002 Paris.<br>
      Prestation : développement d'une application de gestion de fichiers PDF, effectuée en novembre.</p>
      <div class="box">Échéance de paiement : 30 jours fin de mois</div>
      <div class="total">Total TTC : 1 250,00 €</div>
      <p class="small">Document généré automatiquement — merci de votre confiance.</p>
    </div>
  </body></html>`);
  await page.pdf({ path: process.argv[2], format: 'A4', printBackground: true });
  await browser.close();
})();
