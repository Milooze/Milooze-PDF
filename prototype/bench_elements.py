# -*- coding: utf-8 -*-
"""
Banc d'essai de l'éditeur d'éléments (pdf_elements.py).

Pour chaque PDF :
1. Relecture puis réécriture sans modification : le flux doit être identique octet pour octet.
2. Chaque paragraphe réécrit avec son propre texte : aucune modification (les lignes
   identiques sont conservées telles quelles).
3. Chaque paragraphe **réécrit de force** (toutes ses lignes régénérées) : mêmes glyphes,
   mêmes positions, mêmes pixels, dans MuPDF et dans PDFium.
4. De vraies opérations (déplacer, supprimer avec remontée, recolorer, recomposer, remplacer
   une ligne, toucher un morceau d'un bloc BT partagé…). Pour chacune, avec MuPDF et PDFium :
   le texte attendu est relu, et **hors de la zone modifiée** aucun caractère n'a bougé et
   aucun pixel n'a changé.

Usage : python bench_elements.py samples/*.pdf out/   (code de sortie 1 en cas d'écart)
"""
import io
import re
import sys
from pathlib import Path

import numpy as np
import pymupdf
from PIL import Image, ImageDraw, ImageFont

from bench import pdfium_origins, pdfium_render
from pdf_elements import PdfEditor, is_identity, rect_map

ZOOM = 3
FAILS = []


def render(data):
    doc = pymupdf.open(stream=data, filetype="pdf")
    pix = doc[0].get_pixmap(matrix=pymupdf.Matrix(ZOOM, ZOOM), alpha=False)
    return np.frombuffer(pix.samples, np.uint8).reshape(pix.h, pix.w, pix.n).astype(int)


def mupdf_chars(data):
    out = []
    for b in pymupdf.open(stream=data, filetype="pdf")[0].get_text("rawdict")["blocks"]:
        for ln in b.get("lines", []):
            for sp in ln["spans"]:
                for c in sp["chars"]:
                    out.append((c["c"], c["origin"][0], c["origin"][1]))
    return out


def page_text(data):
    return re.sub(r"\s+", " ", pymupdf.open(stream=data, filetype="pdf")[0].get_text())


def saved(ed) -> bytes:
    bio = io.BytesIO()
    ed.save(bio)
    return bio.getvalue()


def zone(pg, margin=1.5):
    """Rectangles (coordonnées de page) touchés par les modifications : avant et après."""
    rects = []
    for e in pg.elements:
        if e.deleted or e.color or e.synthetic is not None or not is_identity(e.M):
            if e.synthetic is None:
                rects.append(pymupdf.Rect(rect_map(pg.to_page, e.bbox0)))
            if not e.deleted:
                rects.append(e.bbox)
    return [r + (-margin, -margin, margin, margin) for r in rects]


def outside(pt, rects):
    return not any(r.contains(pt) for r in rects)


def moved_chars(a, b, rects, page_h=None):
    """Caractères hors zone absents (même caractère, même position à 0,001 pt) de l'autre version."""
    index = {}
    for c, x, y in b:
        index.setdefault(c, []).append((x, y))
    bad = 0
    for c, x, y in a:
        p = pymupdf.Point(x, y if page_h is None else page_h - y)
        if not outside(p, rects):
            continue
        if not any(abs(x - x2) < 1e-3 and abs(y - y2) < 1e-3 for x2, y2 in index.get(c, [])):
            bad += 1
    return bad


def pixel_mask(shape, rects):
    m = np.ones(shape[:2], bool)
    for r in rects:
        x0, y0 = max(0, int(r.x0 * ZOOM) - 1), max(0, int(r.y0 * ZOOM) - 1)
        x1, y1 = int(r.x1 * ZOOM) + 2, int(r.y1 * ZOOM) + 2
        m[y0:y1, x0:x1] = False
    return m


def word_y(data, word):
    for w in pymupdf.open(stream=data, filetype="pdf")[0].get_text("words"):
        if w[4] == word:
            return w[3]
    return None


def moved(word, dy_min, dy_max):
    """Contrôle supplémentaire : le mot `word` s'est déplacé verticalement de dy ∈ [dy_min, dy_max]."""
    def test(src, out):
        a, b = word_y(src, word), word_y(out, word)
        if a is None or b is None or not dy_min <= b - a <= dy_max:
            return f"{word!r} déplacé de {None if a is None or b is None else round(b - a, 2)} pt, attendu [{dy_min}, {dy_max}]"
    return test


def check(name, src_bytes, out_bytes, rects, present=(), absent=(), extra=None):
    """Vérifie texte attendu + rien de changé hors zone (MuPDF et PDFium)."""
    errs = []
    if extra is not None and (msg := extra(src_bytes, out_bytes)):
        errs.append(msg)
    txt = page_text(out_bytes)
    errs += [f"texte absent : {t!r}" for t in present if re.sub(r"\s+", " ", t) not in txt]
    errs += [f"texte resté : {t!r}" for t in absent if re.sub(r"\s+", " ", t) in txt]
    h = pymupdf.open(stream=src_bytes, filetype="pdf")[0].rect.height
    m_bad = moved_chars(mupdf_chars(src_bytes), mupdf_chars(out_bytes), rects) \
        + moved_chars(mupdf_chars(out_bytes), mupdf_chars(src_bytes), rects)
    p_bad = moved_chars(pdfium_origins(src_bytes), pdfium_origins(out_bytes), rects, h) \
        + moved_chars(pdfium_origins(out_bytes), pdfium_origins(src_bytes), rects, h)
    A, B = render(src_bytes), render(out_bytes)
    mask = pixel_mask(A.shape, rects)
    m_px = int((np.abs(A - B).max(axis=2)[mask] > 0).sum())
    PA, PB = pdfium_render(src_bytes), pdfium_render(out_bytes)
    mask = pixel_mask(PA.shape, rects)
    p_px = int((np.abs(PA - PB).max(axis=2)[mask] > 0).sum())
    if m_bad or p_bad:
        errs.append(f"caractères déplacés hors zone : MuPDF {m_bad}, PDFium {p_bad}")
    if m_px or p_px:
        errs.append(f"pixels modifiés hors zone : MuPDF {m_px}, PDFium {p_px}")
    print(f"  {'OK ' if not errs else 'ÉCART'} {name}" + ("" if not errs else " — " + " ; ".join(errs)))
    if errs:
        FAILS.append(name)
    return B


def identical_positions(a, b):
    """Pire écart entre les caractères visibles (les espaces en fin de ligne peuvent disparaître)."""
    a = [t for t in a if not (t[0].isspace() if isinstance(t[0], str) else chr(t[0]).isspace())]
    b = [t for t in b if not (t[0].isspace() if isinstance(t[0], str) else chr(t[0]).isspace())]
    key = lambda t: (round(t[2], 1), t[1])
    a, b = sorted(a, key=key), sorted(b, key=key)
    if len(a) != len(b) or any(x[0] != y[0] for x, y in zip(a, b)):
        return None
    return max((max(abs(x[1] - y[1]), abs(x[2] - y[2])) for x, y in zip(a, b)), default=0.0)


def roundtrips(pdf):
    src = Path(pdf).read_bytes()
    ed = PdfEditor(pdf)
    pg = ed[0]
    same = pg._serialize({}, {}) == pg.data
    print(f"  {'OK ' if same else 'ÉCART'} relecture/réécriture sans modification : flux identique octet pour octet")
    if not same:
        FAILS.append(f"{pdf}: flux")
    n_blocks = len(pg.blocks)
    unchanged = 0
    for k in range(n_blocks):
        ed = PdfEditor(pdf)
        b = ed[0].blocks[k]
        b.set_text(b.text)
        unchanged += not any(e.deleted or e.synthetic for e in ed[0].elements)
    ok = unchanged == n_blocks
    print(f"  {'OK ' if ok else 'ÉCART'} paragraphe réécrit avec son propre texte : {unchanged}/{n_blocks} sans aucune modification")
    if not ok:
        FAILS.append(f"{pdf}: set_text identique")
    worst_m = worst_p = 0.0
    bad = []
    for k in range(n_blocks):
        ed = PdfEditor(pdf)
        b = ed[0].blocks[k]
        b.set_text(b.text, _force=True)
        out = saved(ed)
        dm = identical_positions(mupdf_chars(src), mupdf_chars(out))
        dp = identical_positions(pdfium_origins(src), pdfium_origins(out))
        if dm is None or dp is None:
            bad.append(b.text[:30])
            continue
        worst_m, worst_p = max(worst_m, dm), max(worst_p, dp)
    ok = not bad and worst_m < 0.01 and worst_p < 0.01
    print(f"  {'OK ' if ok else 'ÉCART'} {n_blocks} paragraphes régénérés de force : pire écart MuPDF {worst_m:.4f} pt, "
          f"PDFium {worst_p:.4f} pt" + (f" ; glyphes différents : {bad}" if bad else ""))
    if not ok:
        FAILS.append(f"{pdf}: régénération")


def op(pdf, name, fn, present=(), absent=(), extra=None):
    src = Path(pdf).read_bytes()
    ed = PdfEditor(pdf)
    pg = ed[0]
    fn(pg)
    rects = zone(pg)
    out = saved(ed)
    after = check(name, src, out, rects, present, absent, extra)
    for w in dict.fromkeys(ed.warnings):
        print("      ⚠", w)
    return src, out, after, rects


def bt_partial_move(pg):
    ln = pg.find("Client : Société").lines[0]
    ln.runs[1].as_selection().move(0, -6)


def bt_partial_delete(pg):
    pg.find("Client : Société").lines[0].runs[1].as_selection().delete()


CASES = {
    "facture.pdf": [
        ("déplacer un paragraphe", lambda pg: pg.find("Total TTC").elements.move(0, 12), ["Total TTC : 1 250,00 €"], []),
        ("réécrire un montant (police CID)", lambda pg: pg.find("Total TTC").set_text("Total TTC : 1 480,00 €"),
         ["Total TTC : 1 480,00 €"], ["1 250,00"]),
        ("réécrire une phrase (polices Type3 de Chrome)",
         lambda pg: pg.find("Document généré").set_text("Document généré automatiquement — merci pour votre confiance."),
         ["merci pour votre confiance"], ["merci de votre"]),
        ("déplacer un morceau d'un bloc BT partagé", bt_partial_move, ["Client"], []),
        ("supprimer un morceau d'un bloc BT partagé", bt_partial_delete, ["aris."], ["75002"]),
        ("recolorer un titre", lambda pg: pg.find("FACTURE").elements.set_color((0.8, 0.1, 0.1)), ["FACTURE"], []),
        ("supprimer un tracé (bandeau)", lambda pg: pg.paths[0].as_selection().delete(), [], []),
    ],
    "courrier.pdf": [
        ("recomposer un paragraphe justifié",
         lambda pg: pg.find("Madame, Monsieur").set_text(pg.find("Madame, Monsieur").text.replace(
             "la bonne réception", "la bonne et rapide réception")), ["la bonne et rapide réception"], []),
        ("remplacer une date alignée à droite", lambda pg: pg.set_line("Lyon, le 3", "Marseille, le 14 décembre 2026"),
         ["Marseille, le 14 décembre 2026"], ["Lyon"]),
        ("supprimer un paragraphe et remonter la suite", lambda pg: pg.find("Objet : confirmation").delete(flow=True),
         ["Madame, Monsieur"], ["Objet"], moved("Madame,", -28.3, -28.0)),
        ("déplacer une ligne", lambda pg: pg.find("Référence client").elements.move(20, 10), ["CL-2026-00981"], [],
         moved("Référence", 9.99, 10.01)),
        ("recolorer une ligne à styles mélangés", lambda pg: pg.find("Objet").elements.set_color((0.1, 0.5, 0.2)),
         ["Objet : confirmation"], []),
    ],
    "plaquette.pdf": [
        ("réécrire un prix (Type1 issu d'OpenType)",
         lambda pg: pg.find("Tarif annuel").set_text("Tarif annuel : 129 € au lieu de 189 €, valable jusqu'au 28 février."),
         ["129 €", "28 février"], ["149"]),
        ("ajouter des mots (glyphes absents du sous-ensemble)",
         lambda pg: pg.find("Offre spéciale").set_text("Offre spéciale réservée aux nouveaux membres"),
         ["nouveaux membres"], ["adhérents"]),
    ],
    "base14.pdf": [
        ("réécrire un montant (Times non embarquée)", lambda pg: pg.find("Montant total").set_text("Montant total : 3 950,00 EUR"),
         ["3 950,00 EUR"], ["3 400,00"]),
        ("déplacer un titre (Helvetica non embarquée)", lambda pg: pg.find("Rapport annuel").elements.move(0, -20),
         ["Rapport annuel 2026"], []),
    ],
}


def generic_ops(pdf):
    """Pour un PDF quelconque : modifier un mot du plus long paragraphe, déplacer la première image."""
    pg0 = PdfEditor(pdf)[0]
    if pg0.blocks:
        k = max(range(len(pg0.blocks)), key=lambda i: len(pg0.blocks[i].text))
        words = pg0.blocks[k].text.split()
        if len(words) > 4:
            w = max(words[1:-1], key=len)
            new = pg0.blocks[k].text.replace(w, w + " " + w, 1)
            op(pdf, f"recomposer le plus long paragraphe (mot doublé : {w!r})",
               lambda pg: pg.blocks[k].set_text(new), [w + " " + w], [])
    if pg0.images:
        op(pdf, "déplacer et réduire la première image",
           lambda pg: pg.images[0].as_selection().scale(0.8).move(10, 5), [], [])


# Planche avant / après du README : (fichier, opération) -> zone de page montrée
DEMO = {
    ("courrier.pdf", "recomposer un paragraphe justifié"): (20, 20, 580, 150),
    ("courrier.pdf", "remplacer une date alignée à droite"): (20, 20, 580, 80),
    ("courrier.pdf", "supprimer un paragraphe et remonter la suite"): (20, 20, 580, 170),
    ("courrier.pdf", "recolorer une ligne à styles mélangés"): (20, 45, 580, 80),
    ("facture.pdf", "réécrire une phrase (polices Type3 de Chrome)"): (20, 160, 580, 212),
    ("plaquette.pdf", "ajouter des mots (glyphes absents du sous-ensemble)"): (40, 20, 580, 50),
}


def montage(rows, path):
    """Planche avant / après pour le README."""
    try:
        font = ImageFont.truetype("DejaVuSans.ttf", 26)
    except OSError:
        font = ImageFont.load_default()
    ims = []
    for title, src, out, clip in rows:
        pair = []
        for data in (src, out):
            pix = pymupdf.open(stream=data, filetype="pdf")[0].get_pixmap(dpi=144, clip=pymupdf.Rect(clip))
            pair.append(Image.frombytes("RGB", (pix.w, pix.h), pix.samples))
        ims.append((title, pair))
    gap, head = 40, 48
    w = max(p[0].width for _, p in ims) * 2 + gap
    h = head + sum(p[0].height + head for _, p in ims)
    sheet = Image.new("RGB", (w, h), "white")
    d = ImageDraw.Draw(sheet)
    half = (w - gap) // 2
    d.text((10, 10), "Original", fill=(90, 90, 90), font=font)
    d.text((half + gap + 10, 10), "Modifié avec pdf_elements.py", fill=(90, 90, 90), font=font)
    y = head
    for title, (a, b) in ims:
        d.rectangle([0, y, w, y + head - 6], fill=(240, 240, 245))
        d.text((10, y + 8), title, fill=(110, 20, 20), font=font)
        sheet.paste(a, (0, y + head))
        sheet.paste(b, (half + gap, y + head))
        d.line([(half + gap // 2, y + head), (half + gap // 2, y + head + a.height)], fill=(200, 0, 0), width=3)
        y += a.height + head
    sheet.save(path)


def main():
    args = sys.argv[1:]
    outdir = Path(args[-1]) if len(args) > 1 and not args[-1].endswith(".pdf") else Path("out")
    pdfs = [a for a in args if a.endswith(".pdf")]
    outdir.mkdir(exist_ok=True)
    demo = []
    for pdf in pdfs:
        print(f"\n=== {pdf}")
        roundtrips(pdf)
        cases = CASES.get(Path(pdf).name)
        if cases is None:
            generic_ops(pdf)
            continue
        for name, fn, present, absent, *extra in cases:
            src, out, _, rects = op(pdf, name, fn, present, absent, *extra)
            if (Path(pdf).name, name) in DEMO:
                demo.append((name, src, out, DEMO[Path(pdf).name, name]))
    if demo:
        montage(demo, outdir / "elements_avant_apres.png")
        print(f"\nPlanche : {outdir / 'elements_avant_apres.png'}")
    print(f"\n{'Tout est OK' if not FAILS else f'{len(FAILS)} écart(s) : ' + ', '.join(FAILS)}")
    sys.exit(1 if FAILS else 0)


if __name__ == "__main__":
    main()
