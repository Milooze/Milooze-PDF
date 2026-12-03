# Milooze PDF : détecter le texte et le réécrire à l'identique (prototype)

Ce dossier contient un moteur Python, `pdf_text_engine.py`, qui fait deux choses :

1. Il **détecte** le texte d'un PDF glyphe par glyphe. Il relève tout ce qu'il faut pour le
   reproduire : la police exacte, la taille, la couleur, la position de la ligne de base, le
   crénage et l'alignement.
2. Il **réécrit** une ligne modifiée. Tout ce qui n'a pas changé reste **identique à l'original**,
   et ce qui a changé est écrit dans la même police.

Un deuxième module, `pdf_elements.py`, va plus loin : il modifie **n'importe quel élément** de
la page (texte, tracés, images) en ne touchant que les opérateurs concernés. Il sait aussi
recomposer un paragraphe sur plusieurs lignes et faire remonter ce qui suit. Voir le
[§ 7](#7-modifier-tous-les-éléments-dune-page--pdf_elementspy).

`bench.py` mesure objectivement le résultat. Il compare l'original et le PDF modifié avec deux
moteurs de rendu différents : MuPDF, et PDFium, le moteur de Chrome. PDFium place les caractères
comme Acrobat et pdf.js.

![comparaison](out/facture_comparaison.png)

*Pour chaque ligne, de haut en bas : l'original, la méthode naïve (rectangle blanc + Helvetica),
puis ce moteur.*

---

## 1. Pourquoi la détection et la reproduction échouent habituellement

Un PDF ne contient pas du « texte » : il contient des **glyphes dessinés à des positions précises**.
Voici les pièges observés sur les PDF de test (`samples/`).

| Problème | Ce qu'on voit | Ce qu'il faut faire |
|---|---|---|
| Ligatures | `ﬁchiers` ou `eﬀectuée` coupés en 3 morceaux | décomposer `ﬁ` en `fi` sans perdre le glyphe d'origine |
| Polices Type3 (Chrome, Skia) | une phrase découpée en une trentaine de fragments | regrouper par ligne de base, pas par « span » |
| Espaces absents du flux | `Lesproduits` | ajouter un espace implicite si l'écart dépasse la moitié d'un espace |
| Faux gras, ombres | texte détecté en double | fusionner les glyphes superposés, puis les redessiner |
| Polices homonymes | mauvaise police, donc mauvaises largeurs | associer chaque glyphe à l'**objet** police exact, pas à son nom |
| Codes ≠ glyphes (Type1, TrueType simple, polices standard) | caractère absent ou faux après modification | retrouver le code à écrire via `ToUnicode`, `Encoding` et `Differences` |
| Police de remplacement | Helvetica au lieu de Carlito, `€` qui devient `·` | réutiliser la police **embarquée** dans le PDF |
| Rectangle blanc | fond coloré abîmé | n'effacer que les glyphes (fonds, images et traits restent intacts) |
| Position | texte qui « saute » verticalement | placer le texte sur la **ligne de base**, pas sur le haut de la boîte |
| Crénage, interlettrage, justification | ligne plus courte ou plus longue | reprendre l'écart d'origine entre chaque paire inchangée |
| Sous-ensembles de police | le PDF ne contient que les glyphes déjà utilisés | compléter avec la police complète installée (la même police) |
| Couleur | CMJN converti en RVB | réécrire dans le même espace colorimétrique |
| Flux non isolé (Chrome) | texte ajouté déformé ou retourné | entourer le contenu existant de `q … Q` |
| Arrondis des lecteurs | décalage de 0,1 à 0,35 pt selon le lecteur | reproduire la structure des chaînes `Tj/TJ` d'origine (voir §2) |
| Copier-coller | texte ajouté illisible (`�`) ou introuvable par la recherche | créer ou compléter la table `ToUnicode` |

## 2. Comment fonctionne le moteur

### Détection (`PdfTextEngine(...)`)
- Le moteur lit chaque glyphe réellement dessiné avec `page.get_texttrace()` de PyMuPDF. Pour
  chacun, il obtient l'Unicode, l'**identifiant de glyphe**, la police, la taille, la couleur,
  l'opacité, le mode de rendu et l'origine.
- **Association exacte glyphe → objet police** : l'analyse se fait sur une copie en mémoire où
  chaque police embarquée est renommée avec son numéro d'objet. Les polices non embarquées (les
  14 polices standard) sont associées par leur nom.
- **Code à écrire** pour chaque glyphe, selon le type de police :
  - pour une police CID Identity ou une police Type3, c'est l'identifiant de glyphe ;
  - pour une police simple, il est retrouvé à partir de `ToUnicode`, puis de `Encoding` et
    `Differences`, puis de WinAnsi ou MacRoman.
- **Positions exactes au sens de la norme** : MuPDF arrondit les largeurs de glyphes, alors
  qu'Acrobat et Chrome ne les arrondissent pas. Le moteur fait donc une deuxième analyse, sur une
  copie où toutes les largeurs sont augmentées de 1/1000 em. Elle révèle combien de glyphes
  précèdent chacun dans la même chaîne `Tj/TJ`. On en déduit la structure du flux d'origine et les
  positions exactes.
- Reconstruction des **lignes** (ligne de base, colonnes, espaces implicites, doublons), puis des
  **paragraphes**. Le moteur devine aussi l'alignement : gauche, droite, centré ou justifié.
- Apprentissage sur le document : glyphes disponibles par police, crénage par paire, interlettrage.

### Réécriture (`engine.replace(ligne, nouveau_texte)` puis `engine.save(...)`)
1. Le moteur calcule la différence caractère par caractère entre l'ancien et le nouveau texte.
   Ce qui n'a pas changé garde **exactement** sa position, son glyphe et sa police.
2. Pour chaque nouveau caractère, il choisit la police dans cet ordre :
   1. l'**objet police d'origine**, si le glyphe y existe, quel que soit le type de police
      (CID, TrueType, Type1, Type3, police standard). Le rendu est alors identique ;
   2. le programme de police extrait du PDF, ré-embarqué, si le glyphe y est mais n'a pas de code
      dans l'encodage d'origine ;
   3. une police « sœur » de la même ligne (un autre sous-ensemble de la même police) ;
   4. la **même police complète** installée sur le système (rendu identique) ;
   5. un substitut aux mêmes largeurs (Arial → Liberation Sans, Calibri → Carlito…) ;
   6. une police générique, compressée horizontalement pour garder les largeurs d'origine.

   Les cas 4 à 6 sont signalés dans `engine.warnings`, pour pouvoir prévenir l'utilisateur.
3. Le moteur efface **uniquement les glyphes** de la ligne, par une rédaction « texte seul ».
4. Il écrit un flux `BT … ET` qui réutilise l'objet police d'origine chaque fois que c'est
   possible. La couleur, l'espace colorimétrique et l'opacité restent les mêmes. Les chaînes
   `TJ` reprennent la structure d'origine, si bien que MuPDF, PDFium, Acrobat et pdf.js placent
   chacun le texte comme dans l'original.
5. L'alignement est conservé : une date alignée à droite garde son bord droit, et une ligne
   justifiée est rejustifiée.
6. La table `ToUnicode` est mise à jour (créée si elle manque), ce qui garde le copier-coller et
   la recherche corrects.

## 3. Résultats mesurés

Commande utilisée :

```bash
python bench.py samples/facture.pdf samples/courrier.pdf samples/plaquette.pdf samples/base14.pdf out
```

Quatre PDF de producteurs différents ont été testés :

| PDF | Producteur | Particularités |
|---|---|---|
| `facture.pdf` | Chrome | polices CID et Type3, fonds colorés |
| `courrier.pdf` | LibreOffice | TrueType simples, paragraphe justifié, date alignée à droite, gras, italique et normal sur une ligne |
| `plaquette.pdf` | LibreOffice | police OpenType (Inter) embarquée en Type1 avec `ToUnicode`, texte coloré |
| `base14.pdf` | PyMuPDF | Helvetica et Times **non embarquées** (WinAnsi) |

| Test | Résultat |
|---|---|
| Aller-retour : chaque ligne réécrite avec son propre texte (18 lignes) | mêmes glyphes, polices et couleurs ; écart ≤ 0,0004 pt dans MuPDF comme dans PDFium ; 0 pixel différent |
| Modifications réelles (13) : montants, noms, dates, ajouts de mots, plusieurs modifications sur une ligne | texte relu correctement, aucun glyphe vide |
| Reste de la page après modification | 0 pixel modifié, dans MuPDF et dans PDFium |
| Aller-retour sur les PDF modifiés (18 lignes) | exact (≤ 0,0004 pt) |
| Modifier une deuxième fois un PDF déjà modifié (4 PDF) | OK |

`bench.py` renvoie le code de sortie 1 si un écart dépasse 0,01 pt. Il peut donc servir de test
de non-régression en intégration continue.

## 4. Utilisation

```bash
pip install -r requirements.txt
```

```bash
python pdf_text_engine.py detect samples/facture.pdf > lignes.json
```

```bash
python pdf_text_engine.py replace samples/facture.pdf sortie.pdf --find "1 250,00 €" --to "1 480,00 €" --fragment
```

```python
from pdf_text_engine import PdfTextEngine

eng = PdfTextEngine("entree.pdf")
ligne = eng.find_line("Total TTC")
eng.replace(ligne, ligne.text.replace("1 250,00", "1 480,00"))   # anchor="auto" par défaut
eng.save("sortie.pdf")
print(eng.warnings)          # ex. « glyphes manquants complétés avec Carlito-Bold.ttf (same-font) »
```

Pour chaque ligne, `detect` produit :
- le texte, la `bbox` et l'origine de la ligne de base ;
- la police, la taille et la couleur ;
- l'alignement deviné ;
- des indicateurs : `invisible_text` pour une couche OCR, `unreliable_unicode`, `type3_font`…

Le JSON contient aussi, pour chaque police, les caractères qu'elle peut dessiner sans repli
(`known_chars`). Cela permet de prévenir l'utilisateur avant qu'il tape un caractère absent.

**Polices du système** : le moteur cherche les polices complètes dans les dossiers habituels de
Linux, Windows et macOS, ainsi que dans `prototype/fonts/`. Sur un serveur, installez au minimum
les polices aux mêmes largeurs que les polices Microsoft courantes : `fonts-liberation`,
`fonts-crosextra-carlito`, `fonts-crosextra-caladea` et `fonts-dejavu`. Ajoutez dans `fonts/`
les polices de votre charte graphique.

## 5. Intégration dans l'application

- **Backend** : exposer deux routes, par exemple avec FastAPI.
  - `POST /detect` renvoie le JSON ci-dessus.
  - `POST /edit` prend une liste `{line_id, new_text}` et renvoie le PDF.
- **Affichage (pdf.js)** : garder pdf.js pour l'affichage, mais **ne pas** utiliser
  `getTextContent()` pour l'édition. Cette fonction ne donne ni la couleur, ni l'identifiant de
  glyphe, ni la police réelle. Utiliser plutôt les lignes du JSON pour placer les zones éditables,
  positionnées sur la ligne de base (`baseline_origin`) et non sur le haut de la boîte.
- **Aperçu pendant la saisie** : pour que la zone éditable ressemble au rendu final, charger la
  police extraite du PDF avec `FontFace`. Il faut pour cela l'exposer par une route `/font/{xref}`.
- **Tout en JavaScript ?** C'est possible avec `mupdf.js` (MuPDF compilé en WebAssembly), mais il
  faudra porter ce moteur. Le backend Python reste le chemin le plus court.

## 6. Limites connues et suites possibles

- **PDF scannés** : il n'y a pas de texte, il faut d'abord un OCR (ocrmypdf ou Tesseract).
  L'indicateur `invisible_text` repère une couche OCR existante.
- **Polices Type3 sans nom** (Chrome en produit pour certaines polices OpenType) : les glyphes
  existants sont réutilisés. Un caractère absent est complété par une police approchante, mise à
  l'échelle, et c'est signalé dans `engine.warnings`.
- **Une ligne à la fois** : `pdf_text_engine.py` ne recompose pas un paragraphe sur plusieurs
  lignes. `pdf_elements.py` le fait (§ 7).
- **Non testé pour l'instant** :
  - pages pivotées et texte vertical ;
  - texte dans un masque ou un groupe de transparence ;
  - écritures complexes comme l'arabe ou les écritures indiennes (il faudrait HarfBuzz pour placer
    les nouveaux glyphes).
- **Structure du flux** : dans `pdf_text_engine.py`, l'effacement passe par la rédaction MuPDF,
  qui réécrit le flux de la page. Les positions du reste de la page sont vérifiées identiques, mais
  la structure interne du flux change. `pdf_elements.py` n'a pas ce défaut : le reste du flux est
  recopié octet pour octet.

## 7. Modifier tous les éléments d'une page : `pdf_elements.py`

### Le problème

Modifier un vrai document, comme un CV, ne se limite pas à remplacer une ligne. Il faut aussi
déplacer un bloc, supprimer un paragraphe et faire remonter la suite, recomposer un texte plus
long sur plusieurs lignes, recolorer, ou changer une photo.

Les scripts de retouche de CV du dépôt `alternance` montrent ce qu'on fait faute d'outil.
`apply_edits.py` (198 lignes) découpe le flux de la page par recherche de chaînes exactes
(`content.index('... BT 1 0 0 1 20 593.8898')`). Les noms de polices (`F3+0`), d'états graphiques
(`gRLs10`), les couleurs et les coordonnées y sont écrits en dur, et toute la colonne de gauche est
recomposée à la main. La moindre retouche du PDF source casse le script, et chaque nouvelle
modification demande de relire le flux.

### Le principe : travailler au niveau des opérateurs

1. **Découpage.** Le flux de la page est découpé en opérateurs, et chacun garde ses octets exacts.
2. **Interprétation.** Le flux est rejoué en suivant l'état graphique : matrice `cm`, couleurs,
   épaisseur, opacité, découpe, et état du texte (`Tf`, `Tc`, `Tw`, `Tz`, `TL`, `Tr`, `Ts`, `Tm`).
   Chaque opérateur d'affichage devient un **élément** avec son emprise : un morceau de texte, un
   tracé, une image (`Do` ou image en ligne), un formulaire, un dégradé ou une découpe.
3. **Lignes et paragraphes.** Les morceaux de texte sont regroupés en lignes (même ligne de base),
   puis en paragraphes (même police, interligne régulier, même bord gauche), avec leurs puces.
   Le module détecte l'alignement (gauche, droite, justifié), la largeur de colonne (filets,
   lignes voisines) et les retours à la ligne forcés.
4. **Modification ciblée.** Seuls les opérateurs des éléments concernés changent. **Tout le reste
   du flux est recopié octet pour octet.**

| Opération | Ce qui est écrit dans le flux |
|---|---|
| Déplacer ou agrandir un tracé | coordonnées réécrites (`re` devient `m l l l h` si la transformation tourne) |
| Déplacer une image, un formulaire, un dégradé | opérateur entouré de `q … cm … Q` |
| Déplacer un bloc de texte | `Tm` multipliés ; si le bloc `BT` est partagé, positions rendues absolues |
| Supprimer | opérateur retiré ; si le texte suivant en dépend, il est remplacé par un simple décalage `[n] TJ` |
| Recolorer | couleur posée avant l'opérateur, puis l'ancienne restaurée après |
| Remplacer une image | nouvel objet image à la place de l'ancien (même nom, même place) |
| Réécrire un paragraphe | lignes inchangées gardées telles quelles ; les autres sont écrites dans les polices d'origine |
| Faire remonter la suite (`flow`) | ce qui est sous le paragraphe, dans sa colonne, est déplacé de la différence de hauteur |

Les découpes (`W n`) dont tout le contenu est sélectionné suivent ce contenu. Une photo garde
ainsi son masque rond.

### Réécrire un paragraphe à l'identique

- Le style de chaque caractère vient de l'ancien texte : les caractères inchangés gardent le leur,
  et un caractère inséré prend celui de son voisin. Une ligne qui mêle gras, italique et couleurs
  garde donc sa mise en forme.
- Le paragraphe est recomposé avec les **largeurs réelles des polices**. Une ligne identique à
  l'original garde sa largeur d'origine, crénage compris : elle se recoupe donc au même endroit.
- Les paires de caractères inchangées gardent leur écart d'origine. Cela vaut pour le crénage,
  les espaces implicites et l'espacement de justification.
- Le nouveau texte est repositionné (`Tm` absolu) là où l'original repositionnait, et seulement
  là. MuPDF, qui arrondit les largeurs, et PDFium, qui ne les arrondit pas, placent donc chaque
  glyphe comme sur l'original.
- **Cas particuliers conservés :**
  - les ligatures marquées `/ActualText` (« ﬁ » lu « fi ») gardent leur glyphe et leur texte ;
  - les espaces qui ne sont qu'un saut de position (polices Type3 de Chrome) restent des sauts ;
  - les opérateurs qui n'affichent qu'une espace suivent leur ligne ;
  - les espaces multiples (« a  ·  b ») sont conservés.
- Les nouveaux glyphes suivent la même chaîne de polices que `pdf_text_engine.py` (§ 2) : objet
  police d'origine, programme embarqué, police complète installée, puis substitut. Les cas
  approchants sont signalés dans `ed.warnings`.

### Résultats mesurés

Commande utilisée :

```bash
python bench_elements.py samples/*.pdf out
```

On peut ajouter d'autres PDF en arguments : ils reçoivent les tests génériques. Le CV du dépôt
`alternance` a été testé ainsi.

| Test (4 PDF de test + 1 CV) | Résultat |
|---|---|
| Relecture puis réécriture sans modification | flux identique **octet pour octet** (5/5) |
| Chaque paragraphe réécrit avec son propre texte (67 paragraphes) | aucun opérateur modifié |
| Chaque paragraphe **régénéré de force** (toutes ses lignes réécrites) | mêmes glyphes ; écart **0,0000 pt** dans MuPDF et dans PDFium |
| 18 modifications réelles : déplacer, supprimer + remonter, recolorer, recomposer un justifié, date alignée à droite, morceau d'un `BT` partagé, tracé, police Type3, CID, Type1, polices standard, image | texte attendu relu ; **hors de la zone modifiée, 0 caractère déplacé et 0 pixel changé**, dans MuPDF et dans PDFium |
| Révision réelle du CV : `apply_edits.py` (198 lignes) réécrit en `apply_edits_v2.py` (73 lignes déclaratives) | 2 804 caractères identiques au résultat du script d'origine (≤ 0,00006 pt) ; 160 tracés identiques (≤ 0,0005 pt) ; même image au même endroit |

Le banc renvoie le code de sortie 1 au moindre écart.

![avant / après](out/elements_avant_apres.png)

*À gauche l'original, à droite le résultat. Le reste de chaque page est inchangé au pixel près.*

### Utilisation

```python
from pdf_elements import PdfEditor

ed = PdfEditor("cv.pdf")
pg = ed[0]
pg.find("Étudiant en 3e année").set_text("Nouveau profil…", flow=True)  # recompose + remonte la suite
pg.find("Habitué aux environnements").delete(flow=True)
pg.set_line("Lyon, le 3", "Marseille, le 14 décembre 2026")          # une seule ligne, alignement gardé
pg.find("Objet").elements.set_color((0.1, 0.5, 0.2))
pg.select(rect=(10, 400, 180, 600)).move(dy=12)                      # tout ce qui est dans un rectangle
photo = pg.images[0]
photo.replace("photo.png")
photo.as_selection().scale(0.95)
ed.save("cv_modifie.pdf")
print(ed.warnings)
```

- `pg.find(texte)` renvoie le paragraphe qui contient ce texte (`pg.find_all` les renvoie tous).
- `pg.blocks`, `pg.lines`, `pg.images`, `pg.paths` et `pg.texts` listent ce qui est détecté.
- `pg.select(rect=…, kinds=…)` sélectionne par zone. `pg.below(paragraphe)` sélectionne ce qui est
  dessous dans la même colonne.
- Une sélection se déplace (`move`), se met à l'échelle (`scale`, `about=` pour le centre), se
  recolore (`set_color`) ou se supprime (`delete`). Deux sélections s'additionnent avec `+`.

En ligne de commande :

```bash
python pdf_elements.py list samples/courrier.pdf > elements.json
```

```bash
python pdf_elements.py edit samples/courrier.pdf sortie.pdf script.json
```

`list` renvoie les paragraphes (texte, emprise, police, taille, couleur, interligne, largeur,
alignement, puce) et les éléments, ce qu'il faut à une interface pour placer ses zones de
sélection. `edit` applique un script JSON, ce qui donne directement le format d'une route
`POST /edit` :

```json
[
  {"op": "set_line", "find": "Lyon, le 3", "text": "Marseille, le 14 décembre 2026"},
  {"op": "set_text", "find": "Madame, Monsieur", "text": "Madame, Monsieur, votre commande…", "flow": true},
  {"op": "delete", "find": "Référence client", "flow": true},
  {"op": "color", "find": "Objet", "rgb": [0.1, 0.5, 0.2]},
  {"op": "move", "find": "Objet", "dx": 0, "dy": -10},
  {"op": "scale", "image": 0, "factor": 0.9},
  {"op": "replace_image", "image": 0, "file": "photo.png"}
]
```

### Limites

- **Formulaires** (`Do` d'un XObject de type Form) : ils sont déplacés ou supprimés en bloc, mais
  leur contenu n'est pas analysé. Un texte placé dans un formulaire n'est donc pas modifiable.
- **Motifs** : un tracé rempli d'un motif (`pattern`) se déplace, mais pas son motif, qui reste
  attaché à la page.
- **Remontée de la suite** : le module considère que la suite est ce qui est sous le paragraphe,
  dans la même colonne. Une mise en page sur plusieurs colonnes qui se chevauchent demande de
  préciser `flow_until` ou de sélectionner à la main.
- **`/ActualText` sur plusieurs glyphes** : seul le cas d'un glyphe (ligature, symbole) est
  conservé quand la ligne est réécrite.
- **Non testé pour l'instant** : pages pivotées, texte vertical, écritures complexes (il faudrait
  HarfBuzz pour placer les nouveaux glyphes).

## Fichiers

| Fichier | Rôle |
|---|---|
| `pdf_text_engine.py` | le moteur (détection + réécriture) et sa ligne de commande |
| `bench.py` | banc d'essai : aller-retour, vraies modifications et double modification, vérifiés avec MuPDF et PDFium |
| `pdf_elements.py` | l'éditeur d'éléments (§ 7) : texte, tracés, images, recomposition de paragraphes, et sa ligne de commande |
| `bench_elements.py` | banc d'essai de l'éditeur : flux octet pour octet, régénération forcée, vraies opérations vérifiées hors zone |
| `make_sample.js`, `samples/*.html` | génèrent les PDF de test (Chrome via Playwright, LibreOffice) |
| `samples/` | PDF de test |
| `out/` | PDF modifiés et planches de comparaison produits par `bench.py` et `bench_elements.py` |
