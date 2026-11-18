# Milooze PDF

Application web installable (PWA, build statique à chemins relatifs) pour **relire,
corriger et exporter** des PDF générés ou retouchés par une IA, sur ordinateur comme sur
téléphone. Tout s’exécute dans le navigateur : aucun document n’est envoyé à un serveur
(seule la révision par Claude, optionnelle, contacte l’API Anthropic avec la clé de
l’utilisateur).

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # vérification TypeScript + build de production dans dist/
npm run preview    # sert dist/ (service worker actif)
npm test           # tests unitaires (Vitest)
```

## Applications téléchargeables

| Plateforme | Format | Construction |
|---|---|---|
| Windows | installeur `.exe` (NSIS) et exécutable portable | `cd desktop && npm install && npm run dist:win` |
| macOS | `.dmg` / `.zip` (signature ad hoc) | `npm run dist:mac` (sur un Mac) |
| Linux | `.AppImage`, `.deb` | `npm run dist:linux` |
| Android | `.apk` (Capacitor, WebView système) | `npm run build && npx cap sync android && cd android && ./gradlew assembleDebug` |
| Tous | application web installable (PWA, hors ligne) | servir `dist/` en HTTPS |

Le workflow `.github/workflows/milooze-apps.yml` exécute les tests puis construit
l'APK Android et les installeurs Windows, macOS et Linux à chaque modification, et
les publie sur la page *Releases* du dépôt avec des noms stables (liens directs,
toujours vers la dernière version) :

- Windows : `releases/latest/download/Milooze-PDF-Windows-portable.exe` (sans
  installation) ou `Milooze-PDF-Windows-installateur.exe` ;
- Android : `releases/latest/download/Milooze-PDF-Android.apk` ;
- macOS : `Milooze-PDF-macOS.dmg` ; Linux : `Milooze-PDF-Linux.AppImage` / `.deb`.

**Signature du code** : sans certificat, les installeurs sont publiés non signés (Windows
affiche « Windows a protégé votre ordinateur »). Pour les signer, ajoutez dans les
secrets du dépôt (*Settings › Secrets and variables › Actions*) : `CSC_LINK` (certificat
`.pfx` / `.p12` encodé en base64, ou son URL) et `CSC_KEY_PASSWORD` ; pour macOS
(Developer ID), ajoutez `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` et `APPLE_TEAM_ID`
pour la notarisation. La CI le détecte seule et l'indique dans les notes de version.

- **Bureau (Electron)** : l'application web est servie par un protocole `app://`
  privilégié (workers, WebAssembly et polices comme sur le web), sans serveur
  local ; un PDF ouvert depuis l'explorateur (« Ouvrir avec », glisser sur
  l'icône) s'ouvre dans l'application. **Mises à jour** : la version (1.0.N, numéro de
  la construction) est comparée une fois par jour à la dernière publiée sur la page
  *Releases* ; une nouvelle version s'annonce avec un bouton « Télécharger » (le bon
  installeur pour le système). Désactivable, et recherche immédiate, dans
  Paramètres › Mises à jour. La page *Releases* d'un dépôt privé n'est pas lisible sans
  compte : la vérification l'indique alors simplement.
- **Android (Capacitor)** : exports enregistrés dans *Documents › Milooze PDF* et
  partageables par la feuille de partage du système ; bouton Retour qui ferme
  fenêtres et tiroirs ; « Ouvrir avec Milooze PDF » depuis Fichiers, Gmail, Drive.

## Fonctionnalités

**Édition native du texte du PDF** — un double-clic (double-tap sur mobile) sur un bloc
du PDF l’ouvre en édition directement sur la page :
- **bloc ouvert à l’identique** : chaque ligne du PDF reste une ligne (sauts de ligne
  conservés à l’ouverture, à la saisie, en révision IA et à l’export) et chaque
  caractère garde sa **couleur exacte lue dans le flux de contenu** (opérateurs
  g / rg / k / cs + sc / scn, XObjects Form compris), sa police, sa graisse, son
  italique et son corps (texte riche par segments) ; un caractère saisi prend le style
  du segment où se trouve le curseur ;
- **police du PDF réutilisée telle quelle** (« Exact Match ») : le programme TrueType ou
  OpenType incorporé est lu dans le dictionnaire de police, sa correspondance Unicode →
  glyphe reconstituée depuis le PDF (ToUnicode, CIDToGIDMap, encodage), la police
  recomposée en sfnt chargeable (cmap Unicode, OS/2, name, post synthétisées, tables de
  positionnement retirées pour retrouver les avances du PDF) et enregistrée pour
  l’aperçu, l’éditeur, la mesure et l’export ; un caractère saisi absent du
  sous-ensemble est composé, caractère par caractère, dans la famille livrée dont les
  avances de glyphes sont les plus proches ; les polices **Type 1** (pdfLaTeX,
  LibreOffice) et **CFF nues** (« Type1C », « CIDFontType0C » : InDesign, Illustrator,
  LuaLaTeX) sont réutilisées aussi, via la conversion OpenType que pdf.js fait déjà pour
  les afficher (instance dédiée ouverte à la demande, fermée après inactivité) ;
- à défaut (police non incorporée, Type 3), police reconnue par son nom réel
  (BaseFont lu dans le flux) puis **vérifiée par les métriques** (largeur réelle de
  chaque ligne, à son propre corps, comparée à celle de chaque famille candidate, mise
  en forme HarfBuzz) ;
- approche `Tc` et espacement des mots `Tw` lus dans le flux, écart de chasse résiduel
  compensé par une approche propre à chaque segment (largeur de ligne d’origine à
  ~0,02 pt près), blancs entre fragments gardés à leur largeur réelle (justification,
  tabulations), exposants et indices rattachés à leur ligne avec leur décalage de ligne
  de base ; interlignage ajusté sur les lignes de base du PDF ;
- blocs détectés avec leurs lignes exactes : un libellé en gras suivi de sa valeur en
  romain reste un seul bloc, un exposant ne crée pas de faux saut de ligne ;
- **pages scannées** : la reconnaissance du texte (OCR local, à la demande) en fait des
  blocs modifiables comme les autres, recouverts d’un aplat de la couleur du papier ;
- texte de l’éditeur et de l’aperçu composé à un corps agrandi puis réduit : les lignes
  tombent sur les lignes de base d’origine à ~0,05 pt près même à 5 ou 6 pt (le
  navigateur arrondit sinon les jambages au pixel), curseur dessiné à l’échelle de
  l’écran ;
- les **glyphes d’origine sont retirés du flux de contenu** (pas recouverts) : le texte
  voisin reste au même endroit, à 0,05 pt près ; l’aperçu, les vignettes et l’export
  affichent la même page réécrite ; repli automatique sur un masque de couleur si une
  police n’est pas analysable (signalé dans l’inspecteur) ;
- **couche delta** : chaque bloc conserve son texte d’origine, l’historique de ses
  versions (original, retouches humaines, propositions de Claude acceptées, avec modèle
  et consigne) et la provenance de sa dernière modification ; retour à n’importe quelle
  version, export de la couche dans le JSON ;
- **copier-coller** : dans l’éditeur, une sélection emporte ses styles (couleur, graisse,
  italique, police, corps, approche, exposant) et se colle à l’identique dans un autre
  bloc, ou avec ses styles dans Word, Docs ou un courriel (HTML) ; le HTML d’une autre
  application se colle avec gras, italique, couleur, corps et paragraphes ; hors édition,
  Ctrl/⌘ C, X et V copient, coupent et collent les éléments sélectionnés, un texte ou une
  image du presse-papiers ; Ctrl/⌘ C sur un bloc du PDF survolé copie son texte ;
- **texte qui s’écoule** : un bloc qui a grandi et déborde sur la suite affiche
  « Décaler la suite » (sur la page et dans l’inspecteur) : le texte qui le suit dans sa
  colonne descend d’autant, écarts d’origine conservés, en une étape annulable (les
  filets et images ne bougent pas ; un pied de page éloigné n’est pas entraîné) ;
- **tableaux cellule par cellule** : les colonnes d’un tableau sont reconnues (lignes
  courtes ayant des voisines sur la même ligne de base, ou rangées fusionnées par pdf.js
  découpées sur leurs gouttières communes) ; chaque cellule est un bloc à part, alignée
  comme sa colonne (montants à droite), qui dispose de la largeur libre jusqu’à la
  colonne voisine et, si le texte saisi ne tient plus, se resserre (approche puis corps,
  jusqu’à 70 %) au lieu de passer à la ligne.

Le détail de l’audit et des choix (limites, solutions, extraits de code, pistes pour les
polices CFF / Type1 et l’écriture manuscrite) est dans `docs/audit-edition-texte.md`.

**Rechercher et remplacer** (Ctrl/⌘ F, Ctrl+H) — dans tout le document, texte d’origine
du PDF et texte modifié, sans tenir compte des accents ni de la casse (« batiment » trouve
« Bâtiment »), options « respecter la casse » et « mot entier » ; résultats surlignés sur
les pages, liste avec extraits, passage de l’un à l’autre (Entrée, Maj+Entrée, F3).
Remplacer un résultat ou tous en une seule modification annulable : le texte remplacé
garde la police, la couleur et la taille de l’occurrence, et sa casse (« BÂTIMENT » →
« HALL »). Le texte dessiné en traits (certains plans CAO) n’est pas cherchable.

**Formulaires PDF** — les champs d’un formulaire (texte, zone multiligne, case à cocher,
bouton radio, liste déroulante, liste à choix multiples) sont mis en évidence et se
remplissent directement sur la page ; saisies annulables, enregistrées avec le projet,
effaçables d’un clic (inspecteur de page). À l’export, les valeurs sont écrites dans le
formulaire, qui reste remplissable dans le PDF obtenu, ou figé sur demande (toujours en
PDF/A).

**Typographie** — mise en forme HarfBuzz (ligatures, crénage, alternances contextuelles)
partagée par l’aperçu, la césure et l’export ; polices incorporées en Type0 / CIDFontType2
(Identity-H) réduites par `hb-subset` en conservant les identifiants de glyphes, avec
table ToUnicode (copier-coller et recherche exacts, ligatures comprises) ; aucun glyphe
`.notdef` (caractère absent remplacé et signalé). Familles métriquement compatibles :
Arimo ≈ Arial/Helvetica, Tinos ≈ Times, Cousine ≈ Courier, Carlito ≈ Calibri,
Caladea ≈ Cambria, plus Inter, Roboto, Open Sans, Lato, Source Serif 4, JetBrains Mono.

**Révision par Claude**
- Sélecteur de modèle dans les paramètres : liste dynamique lue sur l’API Models pour
  la clé saisie (modèles actifs, capacités : effort, sorties structurées, contexte),
  liste par défaut sans clé (Opus 5.5, Sonnet 5.5, Haiku 5.5).
- **Révision de tout le document** (inspecteur « Document » ou palette de commandes) :
  les pages sont relues l’une après l’autre avec une progression et un bouton
  « Arrêter », puis un rapport liste chaque correction proposée à l’endroit exact du
  changement (mot barré / mot ajouté, raison donnée par Claude), à accepter, rejeter ou
  voir sur la page, une par une ou toutes à la fois.
- Révision d’un bloc ou de **toute la page** (sortie JSON structurée) : chaque
  proposition apparaît sur la page en mini-diff « Ancien / Nouveau », à accepter ou
  rejeter en un clic ou un tap (Entrée / Échap) ; barre de revue pour naviguer entre les
  propositions et tout accepter ; chaque acceptation est annulable.
- Repli serveur (`fallbacks: "default"`) sur les modèles qui le permettent, effort
  `medium`, gestion des refus et des erreurs d’API.

**Mesures sur plan** (outil Mesure, K) — distance (Maj : angle droit) et surface d’un
rectangle, posées sur la page avec leur valeur ; échelle par page (1:50, 1:100…,
mm / cm / m, applicable à tout le document) ou **étalonnage sur une cote connue** (on
mesure la cote « 7718 », on saisit sa valeur, toutes les mesures de la page suivent) ;
mesures exportées dans le PDF.

**Tableaux vers Excel** (menu Fichier, inspecteur de page) — on encadre un tableau sur
la page (ou « Toute la page ») : lignes, colonnes et cellules vides sont reconstituées
depuis le texte, avec un aperçu avant export ; « Copier » pour coller dans un tableur,
ou « Télécharger .xlsx » (nombres reconnus — « 1 248,00 » → 1248 —, codes et
références gardés en texte, première ligne en titres figée). Pages scannées : après
la reconnaissance du texte.

**Signets et liens** — le plan du PDF (signets) est repris à l’ouverture, et à
l’insertion d’un autre PDF (regroupé sous son nom) ; panneau « Signets » à côté des
pages : aller à, ajouter sur la page affichée (titre proposé d’après son premier
titre), renommer (double-clic), supprimer ; ils forment le sommaire cliquable du PDF
exporté (pages retirées ignorées). Les liens du PDF d’origine survivent à l’export :
un renvoi interne suit sa page même déplacée, et disparaît si elle n’est plus
exportée (au lieu de dupliquer des pages orphelines). Outil **Lien** (W) : encadrer un
texte ou cliquer sur une ligne — la cible est devinée (adresse web, courriel,
« page 12 ») et se règle dans l’inspecteur (adresse ou page, « Tester ») ; l’inspecteur
de page propose de **rendre cliquables toutes les adresses web** écrites dans le texte.

**Rapport de relecture** (menu Fichier, inspecteur « Document ») — ce qui a été fait sur
le document : statut de chaque page, textes modifiés avec l’extrait avant / après (mots
retirés barrés en rouge, ajoutés en vert), à la main ou par Claude (modèle, consigne),
notes (ouvertes / résolues), tampons et autres annotations. En **PDF** mis en page
(synthèse, tableau des pages, détail) ou en **Excel** (une feuille par rubrique ; les
montants cités dans les extraits restent du texte).

**Relecture** — surlignage / soulignement / barré accrochés aux lignes, notes,
tampons, dessin, signatures, images, masques ; pages (réorganisation, insertion,
rotation, recadrage) ; image de marque (en-têtes, pieds, numérotation, filigrane).

**Comparaison** — PDF importé ↔ rendu réel de l’export : mots ajoutés / supprimés,
décalages, diff pixel, pages déplacées ; une colonne à la fois sur téléphone.

**Révisions d’un plan** (menu Fichier → « Comparer avec une autre révision… ») — on
choisit l’ancien indice du plan : les pages sont appariées (par leur texte si des pages
ont été ajoutées ou retirées), les deux rendus sont **recalés automatiquement** (plan
re-tracé ou décalé) puis superposés : inchangé en gris, retiré en rouge, ajouté en vert.
Les différences sont regroupées en **zones numérotées** (« Modification, en bas à
droite »), une cote modifiée est entourée en entier (« 7718 → 7720 ») ; modes
Superposition, Rideau (poignée à glisser) et Côte à côte, zoom et zone suivante /
précédente ; « Marquer les zones sur le document » pose des **nuages de révision**
(annulables, exportés dans le PDF). Le fichier de référence n’entre ni dans le document
ni dans l’export.

**Export** — PDF Web, Impression, Archivage PDF/A-2b (XMP, sRGB), PDF interrogeable
(OCR Tesseract local), Markdown, JSON (avec couche delta) ; préréglages ; contrôle avant
export ; **caviardage sécurisé** : le texte sous les masques est retiré du flux, la page
n’est recomposée en image que si une image ou un tracé porteur d’information est touché.
Sur mobile, le fichier exporté peut être envoyé à une autre application (partage système).
**Extraire et diviser** : exporter seulement certaines pages (« 1-3, 5, 8- »), depuis la
fenêtre d’export, le menu d’une page (« Extraire en PDF… ») ou la sélection de la vue
grille, et découper en plusieurs PDF (un par page, toutes les N pages ou un par plage),
réunis dans une archive .zip.
**Protection** : chiffrement AES-256 (révision 6 de la norme) avec mot de passe
d’ouverture facultatif et droits au choix (impression, copie du texte, modification) ;
le mot de passe n’est jamais enregistré (indisponible en PDF/A, qui interdit le
chiffrement).

**Mobile et PWA** — interface dédiée sous 768 px : barre d’outils au pouce (Pages,
Outils, Claude, Propriétés, Comparer), tiroirs coulissants, fenêtres en feuilles,
défilement natif au doigt, pincement pour zoomer, poignées agrandies. Application
installable : fonctionnement hors ligne (service worker), réception des PDF partagés
depuis les autres applications (Web Share Target), « Ouvrir avec » sur ordinateur
(File Handling).

**Fiabilité** — historique immuable (Immer, fusion des gestes continus), autosauvegarde
IndexedDB avec reprise, fichiers projet `.milooze.json`.

## Performances (gros documents, téléphones)

Mesuré sur trois plans de tuyauterie CAO fusionnés (107 pages, 17 Mo, jusqu'à
1,75 million d'opérations de dessin et 36 Mo de flux décodé par page) :

| Mesure | Avant | Après |
|---|---|---|
| Effacement natif sur la page la plus lourde | 5,1 s, +575 Mo de tas | ~0,6 s, sans pic |
| Retour sur une page déjà vue | 14,9 s | 0,35 s |
| Défilement de la grille (ordinateur) | 12 i/s | 43 i/s |
| Défilement vue page / grille (profil Galaxy S24 Ultra) | — | 46 / 54 i/s |
| Tas JavaScript en fin de session | 770 Mo | 320 Mo |
| Export complet (107 pages) | 7,7 s | 4,1 s |

Mécanismes : analyseur de flux sans conservation des opérations, cache des
rendus de page sous budget mémoire (resserré sur mobile), vignettes dérivées des
rendus, priorité stricte aux pages visibles, rendu net différé tant qu'une page
ne fait que passer, libération des listes d'opérations pdf.js, tuile de détail à
pleine résolution aux forts zooms (écrans QHD+), grille à `content-visibility`.

**Stylet (S-Pen)** : pression (trait à largeur variable, identique dans le PDF),
canvas désynchronisé, `pointerrawupdate`, échantillons fusionnés et prédits ;
une fois le stylet détecté, le doigt fait défiler la page (rejet de paume) et le
bouton latéral sert de gomme. Thème **noir OLED** (`#000000`), commandes
fréquentes dans la zone du pouce.

## Architecture

```
src/
  engine/
    content/        lexer du flux de contenu, métriques des polices PDF,
                    effaceur de glyphes (état graphique et texte, XObjects Form)
    typo/harfbuzz   mise en forme HarfBuzz partagée aperçu / mesure / export
    fontMatch.ts    reconnaissance de police par les métriques
    erasedPreview   page source réécrite sans les glyphes remplacés (aperçu)
    eraseTargets    zones à effacer (blocs natifs, caviardage)
    subset.ts       hb-subset (wasm), identifiants de glyphes conservés
    fonts.ts        catalogue des familles, chargement FontFace + HarfBuzz
    pdfjs / render / text / geometry / textLayout / branding
  export/
    fontWriter.ts   polices Type0 / CIDFontType2, TJ avec crénage, ToUnicode
    compose.ts      copie des pages, effacement natif, dessin, OCR, PDF/A
    structured.ts   Markdown et JSON (couche delta comprise)
  state/            stores Zustand, commandes, historique, révisions (couche delta),
                    propositions IA (aiStore), persistance, sessions
  ai/               SDK Anthropic (révision de bloc, de page, API Models), catalogue
  app/              actions, PWA (service worker, partage entrant, lancement)
  components/       interface : layout, canvas, inspector, ai, mobile, dialogs, diff, ui
public/             manifeste, icônes, service worker
```

Points de conception :

- **Une seule géométrie.** Les éléments vivent dans l’espace d’affichage d’origine de la
  page (points, y vers le bas) ; l’export dessine sous une matrice `cm` vérifiée contre
  `PageViewport` de pdf.js pour les quatre rotations.
- **Effacement exact.** L’effaceur rejoue l’état graphique et texte (q/Q, cm, Tf, Tc, Tw,
  Tz, TL, Ts, Td, TD, Tm, T*, Tj, TJ, ', ") avec les largeurs des polices (Type0
  Identity-H, TrueType / Type1 simples, Type3, 14 polices standard), remplace chaque
  glyphe effacé par un décalage TJ équivalent et recopie à l’octet près tout le reste.
- **Aperçu = export.** Même effaceur, même moteur de mise en forme et mêmes fichiers de
  police pour l’écran et pour le PDF produit.

## Tests

`npm test` couvre la géométrie, l’historique, l’extraction de texte, le diff, l’export
structuré, l’effaceur (PDF synthétiques et CV réel), la typographie (ligatures,
crénage, ToUnicode, sous-ensemble à identifiants conservés, polices incorporées valides),
la reconnaissance par les métriques, la couche delta et l’analyse des réponses de Claude.

## Raccourcis

| Action | Raccourci |
|---|---|
| Palette de commandes | Ctrl/⌘ K (dont « Réviser la page avec Claude ») |
| Annuler / rétablir | Ctrl/⌘ Z, Ctrl/⌘ Maj Z |
| Exporter / enregistrer le projet | Ctrl/⌘ S, Ctrl/⌘ Maj S |
| Panoramique | Espace + glisser |
| Zoom | Ctrl/⌘ + / − / 0, Maj 1 (page), Maj 2 (largeur) |
| Outils | V, H, T, M, L, U, X, N, S, D, G, I |
| Vue grille / comparaison | Maj G, Maj C |
| Copier / couper / coller (éléments, texte, image) | Ctrl/⌘ C, Ctrl/⌘ X, Ctrl/⌘ V |
| Copier le texte d’un bloc du PDF survolé | Ctrl/⌘ C (outil Sélection) |
| Proposition de Claude | Entrée (accepter), Échap (rejeter) |

## Limites connues

- Les polices incorporées en CFF nu (`FontFile3 /Type1C`, `/CIDFontType0C` : InDesign,
  LuaTeX) et en Type1 (`FontFile` : pdfTeX) ne sont pas encore réutilisées : repli sur la
  famille livrée la plus proche par les métriques (voir `docs/audit-edition-texte.md`).
- Une approche non nulle désactive les ligatures (comme dans les navigateurs).
- Sans caviardage sécurisé, un masque posé à la main recouvre le texte sans le
  supprimer ; le contrôle avant export le rappelle.
- La conformité PDF/A dépend aussi du PDF source (polices non incorporées, etc.).
