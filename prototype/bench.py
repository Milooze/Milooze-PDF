# -*- coding: utf-8 -*-
"""
Banc d'essai : mesure objectivement la fidélité de la réécriture.

1. Aller-retour : chaque ligne est « modifiée » par son propre texte. Le rendu doit
   rester identique au pixel près : tout écart révèle une erreur de police, de
   position, de couleur ou d'espacement.
2. Vraies modifications : comparaison visuelle original / méthode naïve
   (rectangle blanc + Helvetica) / ce moteur, et vérification que rien d'autre
   sur la page n'a bougé.

Usage : python bench.py samples/*.pdf out/
"""
import sys
from pathlib import Path

import ctypes
import io

import numpy as np
import pymupdf
import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_raw
from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw

from pdf_text_engine import PdfTextEngine, _glyph_has_outline

ZOOM = 3


def render(doc, pno=0, clip=None):
    pix = doc[pno].get_pixmap(matrix=pymupdf.Matrix(ZOOM, ZOOM), clip=clip, alpha=False)
    return np.frombuffer(pix.samples, np.uint8).reshape(pix.h, pix.w, pix.n).astype(int)


def diff_stats(a, b, mask=None):
    d = np.abs(a - b).max(axis=2)
    if mask is not None:
        d = d[mask]
    return int(d.max()) if d.size else 0, float((d > 24).mean() * 100) if d.size else 0.0


def glyph_signature(doc, pno):
    """Tous les glyphes dessinés : (unicode, gid, x, y, taille, couleur, opacité, mode de rendu)."""
    out = []
    for s in doc[pno].get_texttrace():
        for c in s["chars"]:
            out.append((c[0], c[1], c[2][0], c[2][1], s["size"], tuple(round(v, 4) for v in s["color"]),
                        s["opacity"], s["type"]))
    return sorted(out, key=lambda t: (round(t[3], 1), t[2]))


def pdfium_render(src, pno=0):
    """Rendu par PDFium (moteur de Chrome) : largeurs exactes, comme Acrobat et pdf.js."""
    page = pdfium.PdfDocument(src)[pno]
    return np.asarray(page.render(scale=ZOOM).to_pil().convert("RGB")).astype(int)


def pdfium_origins(src, pno=0):
    tp = pdfium.PdfDocument(src)[pno].get_textpage()
    out = []
    for i in range(tp.count_chars()):
        if pdfium_raw.FPDFText_IsGenerated(tp, i):
            continue
        x, y = ctypes.c_double(), ctypes.c_double()
        pdfium_raw.FPDFText_GetCharOrigin(tp, i, ctypes.byref(x), ctypes.byref(y))
        out.append((pdfium_raw.FPDFText_GetUnicode(tp, i), x.value, y.value))
    return out


def pdfium_check(src_path, doc):
    """Écart de position (pt) et de pixels vus par PDFium entre l'original et `doc`."""
    data = doc.tobytes()
    key = lambda t: (round(t[2], 1), t[1])          # ordre de lecture (le flux, lui, peut changer)
    a, b = sorted(pdfium_origins(src_path), key=key), sorted(pdfium_origins(data), key=key)
    if len(a) != len(b) or any(x[0] != y[0] for x, y in zip(a, b)):
        return 99.0, 100.0
    dpos = max((max(abs(x[1] - y[1]), abs(x[2] - y[2])) for x, y in zip(a, b)), default=0.0)
    _, pct = diff_stats(pdfium_render(src_path), pdfium_render(data))
    return dpos, pct


def empty_glyphs(doc, line_text):
    """Glyphes sans dessin dans leur police (ex. police de sous-ensemble mal choisie)."""
    eng = PdfTextEngine(doc)
    bad = []
    for ln in eng.lines:
        if ln.text.strip() != line_text.strip():
            continue
        for g in ln.glyphs:
            sf = eng.fonts.get(g.style.font)
            if g.gid is None or g.text.isspace() or not sf or not sf.buffer or sf.ext not in ("ttf", "otf"):
                continue
            tt = TTFont(io.BytesIO(sf.buffer))
            if not _glyph_has_outline(tt, tt.getGlyphOrder()[g.gid], g.text[0]):
                bad.append(g.text)
    return bad


def roundtrip(pdf):
    """Réécrit chaque ligne avec son propre texte : tout doit rester identique."""
    print(f"\n=== Aller-retour (texte identique) : {pdf}")
    ref_doc = pymupdf.open(pdf)
    worst_pos, worst_pct = 0.0, 0.0
    for i, _ in enumerate(PdfTextEngine(pdf).lines):
        eng = PdfTextEngine(pdf)
        line = eng.lines[i]
        eng.replace(line, line.text)
        eng.apply()
        a, b = glyph_signature(ref_doc, line.page), glyph_signature(eng.doc, line.page)
        same_glyphs = len(a) == len(b) and all(x[:2] == y[:2] and x[4:] == y[4:] for x, y in zip(a, b))
        dpos = max((max(abs(x[2] - y[2]), abs(x[3] - y[3])) for x, y in zip(a, b)), default=0.0)
        _, pct = diff_stats(render(ref_doc, line.page), render(eng.doc, line.page))
        f_pos, f_pct = pdfium_check(pdf, eng.doc)
        ok = same_glyphs and dpos < 0.01 and pct < 0.01 and f_pos < 0.01 and f_pct < 0.01
        worst_pos = max(worst_pos, dpos if same_glyphs else 99, f_pos)
        worst_pct = max(worst_pct, pct, f_pct)
        print(f"  {'OK ' if ok else 'ÉCART'} MuPDF: identiques={same_glyphs!s:5} Δpos={dpos:.4f} pt px={pct:.4f}%"
              f" | PDFium: Δpos={f_pos:.4f} pt px={f_pct:.4f}%  {line.text[:42]!r}")
    print(f"  -> pire écart de position : {worst_pos:.4f} pt ; pire différence de pixels : {worst_pct:.4f}%")
    return worst_pos


def naive(doc, line, new_text):
    """Ce que font la plupart des éditeurs : rectangle blanc + Helvetica."""
    page = doc[line.page]
    g = line.glyphs[0]
    page.draw_rect(line.bbox, color=None, fill=(1, 1, 1))
    col = g.style.color if g.style.colorspace == 3 else (0, 0, 0)
    page.insert_text(line.origin, new_text, fontname="helv", fontsize=g.style.size, color=col)


def edits(pdf, out, cases):
    print(f"\n=== Modifications réelles : {pdf}")
    out.mkdir(parents=True, exist_ok=True)
    ref = pymupdf.open(pdf)
    rows = []
    eng = PdfTextEngine(pdf)
    naive_doc = pymupdf.open(pdf)
    pending = {}                                  # plusieurs modifications sur une même ligne
    for find, repl in cases:
        line = eng.find_line(find)
        pending[line.id] = (line, pending.get(line.id, (line, line.text))[1].replace(find, repl))
    targets = list(pending.values())
    for line, new in targets:
        eng.replace(line, new)
        naive(naive_doc, line, new)
    eng.save(out / (Path(pdf).stem + "_modifie.pdf"))
    for w in dict.fromkeys(eng.warnings):
        print("  ⚠", w)

    # Rien d'autre ne doit bouger : comparer hors des lignes modifiées
    page_ref, page_new = render(ref), render(eng.doc)
    mask = np.ones(page_ref.shape[:2], bool)
    for line, _ in targets:
        r = (line.bbox + (-30, -6, 60, 6)) * ZOOM
        mask[max(0, int(r.y0)):int(r.y1), max(0, int(r.x0)):int(r.x1)] = False
    mx, pct = diff_stats(page_ref, page_new, mask)
    f_ref, f_new = pdfium_render(pdf), pdfium_render(eng.doc.tobytes())
    f_mx, f_pct = diff_stats(f_ref, f_new, mask[:f_ref.shape[0], :f_ref.shape[1]])
    print(f"  Reste de la page : MuPDF diff max={mx}/255 ({pct:.3f}% px) | PDFium diff max={f_mx}/255 ({f_pct:.3f}% px)")

    eng_check = PdfTextEngine(out / (Path(pdf).stem + "_modifie.pdf"))
    for line, new in targets:
        found = any(new.strip() == l.text.strip() for l in eng_check.lines)
        empty = empty_glyphs(eng_check.doc, new)
        print(f"  {'OK' if found and not empty else 'KO'} texte relu après modification : {new!r}"
              + (f"  glyphes vides : {empty}" if empty else ""))
        clip = pymupdf.Rect(line.bbox.x0 - 6, line.bbox.y0 - 4, min(ref[0].rect.x1, line.bbox.x1 + 80), line.bbox.y1 + 4)
        imgs = [render(d, line.page, clip) for d in (ref, naive_doc, eng.doc)]
        rows.append(imgs)

    # Planche comparative
    label_w, pad = 150, 8
    width = max(im.shape[1] for r in rows for im in r) + label_w
    height = sum(im.shape[0] + pad for r in rows for im in r) + pad * len(rows)
    sheet = Image.new("RGB", (width, height), "white")
    dr = ImageDraw.Draw(sheet)
    y = 0
    for r in rows:
        for lab, im in zip(("Original", "Naif (blanc+Helv.)", "Moteur Milooze"), r):
            sheet.paste(Image.fromarray(im.astype(np.uint8)), (label_w, y))
            dr.text((6, y + im.shape[0] // 2 - 6), lab, fill=(0, 0, 0))
            y += im.shape[0] + pad
        dr.line((0, y + pad // 2 - 4, width, y + pad // 2 - 4), fill=(200, 0, 0), width=2)
        y += pad
    sheet.save(out / (Path(pdf).stem + "_comparaison.png"))
    print(f"  Planche : {out / (Path(pdf).stem + '_comparaison.png')}")


CASES = {
    "facture": [
        ("1 250,00 €", "1 480,00 €"),
        ("Dupont", "Martin"),
        ("fin de mois", "fin du mois suivant"),
        ("2026-0142", "2026-0187"),
        ("merci de votre", "merci pour votre"),
    ],
    "courrier": [
        ("3 décembre", "17 décembre"),          # ligne alignée à droite
        ("n° 4471", "n° 5520"),                 # ligne mêlant gras / normal / italique
        ("cinq jours", "trois jours"),          # ligne justifiée
        ("00981", "01234"),
    ],
    "plaquette": [                              # LibreOffice + police OpenType/CFF -> Type1 embarquée
        ("149 €", "129 €"),
        ("31 janvier", "28 février"),
        ("aux adhérents", "aux nouveaux membres"),
    ],
    "base14": [                                 # Helvetica / Times non embarquées
        ("3 400,00", "12 750,50"),
        ("version finale", "version définitive"),
    ],
}

if __name__ == "__main__":
    out = Path(sys.argv[-1]) if len(sys.argv) > 2 else Path("out")
    worst = 0
    for pdf in sys.argv[1:len(sys.argv) - 1 if len(sys.argv) > 2 else None]:
        worst = max(worst, roundtrip(pdf))
        if Path(pdf).stem in CASES:
            edits(pdf, out, CASES[Path(pdf).stem])
            # Re-modifier le PDF déjà modifié (polices ajoutées, noms de ressources déjà pris)
            second = out / (Path(pdf).stem + "_modifie.pdf")
            worst = max(worst, roundtrip(str(second)))
            eng = PdfTextEngine(second)
            line = eng.lines[0]
            new = line.text[::-1].strip() or line.text
            eng.replace(line, new)
            eng.save(out / (Path(pdf).stem + "_modifie_2x.pdf"))
            relu = PdfTextEngine(out / (Path(pdf).stem + "_modifie_2x.pdf"))
            ok = any(l.text.strip() == new for l in relu.lines) and not empty_glyphs(relu.doc, new)
            print(f"  {'OK' if ok else 'KO'} 2e modification d'un PDF déjà modifié : {new!r}")
            worst = max(worst, 0 if ok else 99)
    sys.exit(1 if worst > 0.01 else 0)
