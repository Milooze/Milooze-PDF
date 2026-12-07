# Audit et refonte de la modification du texte existant

Ce document fait le point sur la chaîne « cliquer sur un texte du PDF → le modifier →
le réinjecter » de Milooze PDF : ce qui limitait la fidélité, ce qui a été implémenté
dans cette itération, et ce qui reste à faire (avec la méthode proposée). Les extraits
de code renvoient aux modules du dépôt.

## 1. Chaîne actuelle (après cette itération)

```
pdf.js getTextContent ──► fragments ──► groupLines / mergeSatellites ──► groupBlocks
                                  (engine/text.ts)                        │ bloc cliqué
flux de contenu ──► eraseInContent(onText) ──► sondes : position, corps,  │
                    (content/eraser.ts)        couleur, police (ref), Tc, Tw
                                                                          ▼
                 textElementFromBlock (state/textOps.ts)
                   ├─ colorsForFragment : couleur / police / Tc / Tw par caractère
                   ├─ police : incorporée (pdfFonts.ts) sinon livrée (nom → métriques)
                   ├─ approche = Tc + correction de chasse ; Tw sur les espaces ;
                   │  blanc inter-fragments à largeur réelle ; exposants (rise)
                   ├─ assembleRichBlock : texte riche (runs) + lignes conservées
                   └─ coverRuns : caractères hors sous-ensemble → famille de repli
                                                                          ▼
       éditeur (TextEditor.tsx) ◄──► modèle (runs) ◄──► aperçu (ElementView.tsx)
                                                  └──► export : glyphes d'origine
                                                       effacés (eraser) + texte réécrit
                                                       (compose.ts / fontWriter.ts)
```

## 2. Identification et extraction des blocs

### Limites constatées

| Limite | Effet visible | Cause |
|---|---|---|
| Exposants, indices et appels de note ouvraient une ligne à part | « 25 m² » devenait « 25 m » + « ² » sur deux lignes : faux saut de ligne, mise en page cassée | `groupLines` n'acceptait un fragment sur une ligne que si sa ligne de base était à < 0,3 corps |
| Deux lignes dont la police *dominante* diffère étaient séparées en deux blocs | « **Recommended:** 8 » (gras dominant) et « Mat. List… » (romain) : un clic n'ouvrait que la moitié de l'encadré | `groupBlocks` exigeait la même police dominante |
| Les blancs entre fragments perdaient leur largeur | Texte justifié ou tabulé : mots décalés après réinjection | une espace « normale » remplaçait le blanc mesuré |
| Pages scannées : aucun bloc | Impossible de corriger un scan | pas de couche texte, l'OCR ne servait qu'à l'export |

### Solutions implémentées

**Satellites rattachés à leur ligne** (`engine/text.ts`, `mergeSatellites`) : une ligne
dont le corps est ≤ 0,8 × celui d'une voisine, décalée de 0,08 à 0,75 corps, qui la
recouvre verticalement et lui est accolée horizontalement, est fusionnée avec elle. La
ligne de base d'une ligne devient celle de ses fragments au plus grand corps
(`dominantBaseline`), pas celle du premier fragment rencontré.

```ts
// Rattache les « satellites » (exposants, indices, appels de note) à leur ligne.
for (const cand of out) {
  if (cand === sat || sat.size > cand.size * 0.8) continue;
  const dy = Math.abs(sat.baseline - cand.baseline);
  if (dy < cand.size * 0.08 || dy > cand.size * 0.75) continue;
  const overlap = Math.min(satBox.bottom, box.bottom) - Math.max(satBox.top, box.top);
  if (overlap < (satBox.bottom - satBox.top) * 0.3) continue;
  const inside = satBox.left >= box.left - cand.size * 0.5 && satBox.left <= cand.right + cand.size * 0.6;
  …
}
```

**Blocs à polices mêlées** (`groupBlocks`) : une ligne rejoint un bloc si elle partage
*au moins une* police avec la dernière ligne du bloc (en plus des critères d'interligne
régulier et d'alignement). Un titre dans une autre police, sans police commune, reste un
bloc à part.

**Blancs à largeur réelle** (`textStyles.ts`, `StyledFragment.spaceBefore`) : l'espace
insérée entre deux fragments porte une approche propre égale à `blanc − chasse de
l'espace`, dans un segment d'un seul caractère. `remapRuns` fait hériter une saisie du
dernier caractère *visible*, jamais de cette approche.

**Exposants et indices** (`TextRun.rise`, en multiple du corps de base) : le décalage de
ligne de base est mesuré sur le fragment, porté par le segment, et appliqué par la mise
en page (`LaidOutSpan.rise`), l'aperçu, l'éditeur (`vertical-align`) et l'export.

**Pages scannées** (`engine/ocrText.ts`) : les mots de tesseract.js (boîte, ligne de
base) deviennent des fragments (`fragmentsFromOcr`, corps estimé depuis la hauteur
au-dessus de la ligne de base selon la présence de hampes), regroupés par le même
`groupLines` / `groupBlocks`. Déclenchement à la demande (bouton de l'inspecteur de
page, ou proposition lors d'un clic avec l'outil Texte sur une page sans couche texte).
Un bloc OCR s'édite comme les autres ; n'ayant aucun glyphe à effacer, il recouvre
l'image d'un aplat de la couleur du papier (`erase: 'cover'`), et sa police est choisie
par les métriques parmi toutes les familles livrées.

## 3. Clonage typographique (« Exact Match »)

### Limites constatées

- La police d'origine n'était jamais réutilisée : un texte en Arial devenait Arimo
  (mêmes chasses, dessins proches), mais une police de CAO, de marque ou de titrage
  devenait la famille livrée « la moins éloignée » : formes différentes.
- L'approche `Tc` et l'espacement des mots `Tw` du flux étaient ignorés et absorbés par
  une approche uniforme : le texte avait la bonne largeur mais pas la bonne répartition.
- Un titre très tracké (Tc ≈ 0,2 corps) dépassait la borne de correction (0,15 corps) et
  n'était pas corrigé du tout.

### Solution implémentée : réutiliser la police incorporée

Le flux de contenu donne, pour chaque opération de texte, la **référence de l'objet
police** (`TextProbe.fontRef`). `engine/pdfFonts.ts` lit ce dictionnaire :

1. programme de police `FontFile2` (TrueType) ou `FontFile3 /OpenType` ;
2. correspondance **Unicode → glyphe** reconstituée depuis le PDF lui-même : `ToUnicode`
   (bfchar / bfrange) et `CIDToGIDMap` pour les polices Type0 Identity-H ; encodage de base,
   `Differences`, `cmap (3,0)` / `(1,0)` / `(3,1)` et noms `gXX` pour les polices simples ;
3. **reconstruction sfnt** (`engine/typo/sfnt.ts`, `rebuildFont`) : les sous-ensembles
   incorporés n'ont ni `name`, ni `OS/2`, ni `post`, et une `cmap` partielle ou absente,
   ce que les navigateurs refusent. Les tables de contours et de métriques sont gardées,
   une `cmap` Unicode (formats 4 et 12) est écrite depuis la correspondance du PDF puis
   complétée par celle de la police, `OS/2` / `name` / `post` sont synthétisées, et les
   tables de positionnement (`GPOS`, `kern`, `GSUB`) sont retirées pour que HarfBuzz
   compose avec les **avances nominales**, exactement comme un lecteur PDF ;
4. enregistrement d'une **famille dynamique** `pdf:<source>:<objet>:<repli>`
   (`fonts.ts`, `registerEmbeddedFamily`) : `FontFace` pour l'aperçu et l'éditeur, police
   HarfBuzz pour la mesure et l'export (même sous-ensemble `hb-subset` que les familles
   livrées, `FontFile2` ou `FontFile3 /OpenType` selon les contours).

```ts
// textOps.ts : par police du PDF, la police incorporée si elle est exploitable.
const ref = mostFrequent(pdfRefs.get(fontName));
const id = src && ref ? embeddedFamilyId(src.sourceId, ref, family) : null;
if (id) {
  const fam = await ensureEmbeddedFamily(id);      // extraction + reconstruction (une fois)
  if (fam) {
    await ensureFontLoaded(id, variant.weight, variant.italic); // FontFace puis HarfBuzz
    fonts.set(fontName, { family: id, weight, italic, embedded: true });
    continue;
  }
}
fonts.set(fontName, builtin);                       // sinon : nom, puis métriques
```

**Caractères absents du sous-ensemble.** Un sous-ensemble ne contient que les glyphes
utilisés par le document. `engine/fontCoverage.ts` (`coverRuns`) vérifie chaque
caractère avec HarfBuzz et bascule les absents, caractère par caractère, sur la famille
de repli (celle que les métriques désignent comme la plus proche, inscrite dans
l'identifiant de famille pour survivre à une source fermée). La pile CSS de la famille
dynamique (`"MZ PDF …", "MZ Arimo", sans-serif`) donne le même résultat à l'écran avant
même la validation de la saisie.

**Approche et espacement lus dans le flux.** Les sondes portent désormais `Tc` et `Tw`
apparents (échelle horizontale et CTM comprises). Par fragment :

```ts
const widthWith = (ls: number) => measurer.width(str, { ...st, letterSpacing: ls }) + ls * chars + tw * spaces;
let letterSpacing = tc;                                    // amorce : Tc du PDF
let delta = spacingCorrection(f.w, widthWith(letterSpacing), chars, f.size);
if (delta) { letterSpacing += delta; … }                   // résidu : écart de chasse
// Tw : porté par les seules espaces du fragment (segment d'un caractère).
```

Avec la police incorporée, le résidu est nul : l'approche vaut exactement `Tc`.

### Ce qui n'est pas couvert, et comment le couvrir

| Programme de police | État | Méthode proposée |
|---|---|---|
| TrueType (`FontFile2`), OpenType (`FontFile3 /OpenType`) | **réutilisé** | — |
| CFF nu (`FontFile3 /Type1C`, `/CIDFontType0C`) : InDesign, LuaTeX | **réutilisée** (mise à jour) : conversion OpenType de pdf.js reprise, voir `extractConvertedFont` | ~~envelopper le CFF dans un sfnt `OTTO` : `head`, `hhea`, `maxp` (v0.5), `hmtx` depuis les `/Widths` ou `/W` du PDF (GID ← charset CFF), `cmap` depuis l'encodage / ToUnicode, puis le même `rebuildFont`. ~250 lignes (lecture des INDEX, charset, FDSelect pour les CID).~~ |
| Type1 (`FontFile`) : pdfTeX, LibreOffice | **réutilisée** (mise à jour) : même voie, pdf.js convertit déjà le Type 1 en CFF | ~~conversion Type1 → CFF à écrire~~ : inutile, celle de pdf.js est reprise. |
| Type3 (glyphes dessinés en opérateurs) | repli métrique | chaque glyphe est un mini-flux : rejouable en tracé vectoriel (SVG) pour un rendu à l'identique, mais inexploitable par HarfBuzz ; hors périmètre. |
| Police non incorporée (14 standard) | Arimo / Tinos / Cousine, chasses identiques | — |

### Imiter une « empreinte » manuscrite : faisabilité

- **Texte vectoriel** (le cas des PDF générés) : l'empreinte visuelle *est* la police.
  La réutilisation du programme incorporé la restitue à l'identique, hinting compris.
  Les polices « manuscrites » (Bradley Hand, Segoe Script, Caveat…) sont des polices
  comme les autres : couvertes dès qu'elles sont incorporées en TrueType / OpenType.
  Les variantes contextuelles (`calt`, alternances aléatoires `rand`) sont retirées avec
  `GSUB` pour garantir les avances du PDF ; si un document les utilise, on peut conserver
  `GSUB` uniquement pour les polices dont `/Widths` correspondent aux avances après
  substitution (à vérifier glyphe par glyphe au chargement).
- **Écriture réellement manuscrite** (scan, annotation à l'encre) : aucune police. Deux
  voies réalistes : (a) *collage de glyphes* : découper dans l'image les lettres déjà
  présentes (boîtes de l'OCR au niveau symbole, `tesseract` les fournit), les réassembler
  pour composer le nouveau mot, avec un léger bruit de position et d'échelle ; rendu
  crédible pour des chiffres et des majuscules de formulaire, limité dès qu'une lettre
  manque ; (b) *synthèse par modèle* (réseaux de type DeepWriting / diffusion) : hors
  périmètre d'une application locale sans serveur. Nous recommandons (a) comme suite,
  après l'OCR des pages scannées livré ici, en gardant l'aplat de recouvrement actuel
  comme repli.

## 4. Pipeline de réinjection

Inchangé dans son principe, parce qu'il est déjà le bon : les glyphes d'origine sont
**retirés du flux de contenu** (l'effaceur remplace chaque glyphe effacé par un décalage
égal à son avance dans un opérateur `TJ`, le reste du flux est recopié octet pour octet,
XObjects Form compris), puis le nouveau texte est écrit par-dessus dans une police Type0
sous-ensemble à identifiants de glyphes conservés, avec `ToUnicode`. Rien d'autre dans la
page n'est touché ; l'aperçu, les vignettes et l'export partagent la même page réécrite.

Ce qui change dans cette itération :

- la police écrite peut être le **sous-ensemble de la police incorporée d'origine**
  (`FontFile2`, ou `FontFile3 /OpenType` pour des contours CFF, `fontWriter.ts`) ;
- les **décalages de ligne de base** (exposants) sont écrits comme des lignes à part
  (`drawLine(… line.baseline − rise …)`), avec le corps du segment ;
- les espaces à approche propre sont écrites avec leur approche (`Tc` par segment) :
  la justification d'origine est reproduite au dixième de point ;
- si une police incorporée devient indisponible (source fermée), l'export bascule sur la
  famille de repli au lieu d'échouer (`fontSpecFor`).

Plan de modules (tout est en place) :

```
engine/typo/sfnt.ts       lecture / écriture sfnt, cmap, OS/2, name, post, rebuildFont
engine/pdfFonts.ts        extraction depuis le dictionnaire PDF, ToUnicode, familles pdf:
engine/fonts.ts           catalogue : familles livrées + familles dynamiques (FontFace, HarfBuzz)
engine/fontCoverage.ts    repli caractère par caractère hors sous-ensemble
engine/text.ts            lignes (satellites), blocs (polices mêlées)
engine/textStyles.ts      plages couleur / police / Tc / Tw, assemblage riche (rise, blancs)
engine/ocrText.ts         blocs des pages scannées
engine/clipboard.ts       presse-papiers riche (MIME propre, HTML stylé, texte)
state/textOps.ts          bloc → élément fidèle ; saisie, collage (setElementRich)
state/clipboardActions.ts copier / couper / coller d'éléments et de texte
```

## 5. Copier-coller

- **Dans l'éditeur** : une sélection copiée emporte ses segments (couleur, graisse,
  italique, police, corps, approche, exposant) sous trois formes : type MIME
  `application/x-milooze+json`, HTML stylé (lisible par Word, Docs, un courriel, et qui
  porte aussi le JSON dans `data-milooze`) et texte brut. Un collage insère par le modèle
  (`spliceRich`) : les styles collés sont ré-exprimés par rapport au bloc de destination
  (un texte à 10 pt collé dans un bloc à 5,6 pt garde ses 10 pt via `fontScale`), un
  texte brut prend le style du caractère visible qui précède, le HTML d'une autre
  application conserve gras, italique, couleur, corps, exposants et paragraphes. L'éditeur
  est recomposé après le collage, curseur replacé après l'insertion.
- **Éléments** (Ctrl/⌘ C, X, V hors édition) : éléments sélectionnés copiés et collés
  (décalés de 12 pt, un bloc collé ne remplace rien sur la page), texte ou HTML d'une
  autre application collé en nouveau bloc, image du presse-papiers collée en élément image.
- **Texte du PDF** : avec l'outil Sélection, Ctrl/⌘ C sur un bloc survolé copie son texte
  (lignes conservées).

## 6. Vérifications

- 90 tests unitaires (dont : reconstruction d'une police dépouillée et chargement par
  HarfBuzz avec les avances de la police complète ; extraction d'un sous-ensemble TrueType
  écrit par pdf-lib et repli du seul caractère absent ; exposant rattaché à sa ligne ;
  ligne dont les lignes de base diffèrent d'une fraction de point ; bloc à polices
  mêlées ; blanc à largeur réelle ; collage riche, brut, coupure ; blocs OCR).
- Navigateur (Chromium) sur le plan NC1 : la police TrueType incorporée du plan (Courier
  New, objet 196) est acceptée par le navigateur (`FontFace.status = loaded`) et utilisée
  dans l'éditeur ; sa famille de repli est Cousine (avances identiques) ; un caractère
  absent du sous-ensemble (Ω, 7) est composé dans Cousine ; l'export réécrit un
  sous-ensemble de la police d'origine (`FontFile2`, 910 octets) et le texte modifié
  reste à la position d'origine (x = 172,8, y = 414,48) ; l'encadré « 02 » de la page 2
  (Helvetica non incorporée → Arimo) garde ses quatre lignes, ses couleurs et ses graisses.
- Copier-coller (Chromium) : « Actual: » (gras rouge) collé en fin de ligne « Std » reste
  gras rouge, curseur après l'insertion, éditeur toujours actif ; HTML externe
  (`<b>bold</b>`, `color:#00AA00`) collé avec gras et couleur ; Ctrl+C / Ctrl+V d'un
  élément sélectionné crée sa copie ; Ctrl+C sur un bloc survolé copie son texte.
- Page scannée (image PNG dans un PDF, OCR tesseract.js local) : proposition d'OCR au
  clic avec l'outil Texte, bouton de l'inspecteur, six lignes reconnues telles quelles
  (« Compte rendu de chantier », « Le bardage du bâtiment B est terminé depuis »…),
  paragraphe de trois lignes ouvert en édition, modifié et exporté.
