#!/usr/bin/env python3
"""Modifier les éléments d'une page PDF (texte, tracés, images) au niveau des opérateurs.

Principe
--------
1. Le flux de contenu de la page est découpé en **opérateurs** (`BT`, `Tj`, `re`, `Do`…), en gardant
   pour chacun ses octets exacts.
2. Un interpréteur rejoue le flux et note l'état graphique de chaque opérateur : matrice (CTM),
   couleur, police, taille, découpe (clip). On obtient des **éléments** : morceaux de texte, tracés,
   images, formulaires, et leurs emprises.
3. Les morceaux de texte sont regroupés en **lignes** puis en **paragraphes** (même colonne, même
   police, interligne régulier), avec leurs puces.
4. Une modification ne touche **que les opérateurs des éléments concernés** : déplacer modifie les
   coordonnées (ou la matrice) d'un élément, supprimer retire son dessin, réécrire un paragraphe
   recompose ses lignes dans la même police. Tout le reste du flux est recopié **octet pour octet**,
   ce qui garantit que le reste de la page est strictement identique.

Exemple
-------
    ed = PdfEditor("cv.pdf")
    pg = ed[0]
    pg.find("Étudiant en 3e année").set_text("Nouveau profil…", flow=True)   # recompose + remonte la suite
    pg.find("Habitué aux environnements").delete(flow=True)
    pg.images[0].replace("photo.png")
    pg.images[0].as_selection().scale(0.95)
    ed.save("cv_modifie.pdf")
"""
from __future__ import annotations

import difflib
import json
import math
import re
import sys
from dataclasses import dataclass, field, replace as dc_replace
from pathlib import Path

import pymupdf

from pdf_text_engine import PdfTextEngine, _descendant, _parse_numbers_array, _parse_tounicode, \
    _resolve, _simple_encoding

# --------------------------------------------------------------------------- #
# Matrices affines (convention PDF : vecteurs ligne, mul(A, B) = A puis B)
# --------------------------------------------------------------------------- #
I6 = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)


def mul(m1, m2):
    a, b, c, d, e, f = m1
    A, B, C, D, E, F = m2
    return (a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F)


def inv(m):
    a, b, c, d, e, f = m
    det = a * d - b * c
    if abs(det) < 1e-12:
        raise ValueError("matrice non inversible")
    return (d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det)


def tpt(m, x, y):
    return (x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5])


def is_identity(m, eps=1e-9):
    return all(abs(u - v) <= eps for u, v in zip(m, I6))


def bbox_of(points):
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    return (min(xs), min(ys), max(xs), max(ys))


def rect_map(m, r):
    x0, y0, x1, y1 = r
    return bbox_of([tpt(m, x0, y0), tpt(m, x1, y0), tpt(m, x0, y1), tpt(m, x1, y1)])


def rect_and(r1, r2):
    if r1 is None:
        return r2
    if r2 is None:
        return r1
    return (max(r1[0], r2[0]), max(r1[1], r2[1]), min(r1[2], r2[2]), min(r1[3], r2[3]))


def rect_or(rs):
    rs = [r for r in rs if r]
    if not rs:
        return None
    return (min(r[0] for r in rs), min(r[1] for r in rs), max(r[2] for r in rs), max(r[3] for r in rs))


def num(v: float) -> str:
    s = f"{v:.6f}".rstrip("0").rstrip(".")
    return "0" if s in ("", "-0") else s


def mat(m) -> str:
    return " ".join(num(v) for v in m)


def dot(p, u):
    return p[0] * u[0] + p[1] * u[1]


# --------------------------------------------------------------------------- #
# Lexer : opérateurs avec leurs octets exacts
# --------------------------------------------------------------------------- #
WS = b" \t\r\n\x0c\x00"
DELIM = b"()<>[]{}/%"
_NUM = re.compile(rb"[+-]?(?:\d+\.?\d*|\.\d+)$")


class Name(str):
    """Nom PDF (/F1), distinct d'un opérateur."""


@dataclass(eq=False)
class Op:
    name: str
    args: list
    start: int          # début du premier opérande
    end: int            # fin de l'opérateur
    index: int = -1


class _Lexer:
    def __init__(self, data: bytes):
        self.s, self.n = data, len(data)

    def skip(self, i):
        s, n = self.s, self.n
        while i < n:
            c = s[i]
            if c in WS:
                i += 1
            elif c == 0x25:                       # commentaire
                while i < n and s[i] not in (10, 13):
                    i += 1
            else:
                break
        return i

    def token(self, i):
        """-> (valeur, position suivante, est_un_opérateur)"""
        s, n = self.s, self.n
        c = s[i]
        if c == 0x28:
            return self.string(i)
        if c == 0x3C:
            if s[i + 1:i + 2] == b"<":
                return self.dictionary(i)
            j = s.find(b">", i)
            j = n if j < 0 else j
            h = re.sub(rb"\s", b"", s[i + 1:j])
            if len(h) % 2:
                h += b"0"
            try:
                return bytes.fromhex(h.decode("latin-1")), j + 1, False
            except ValueError:
                return b"", j + 1, False
        if c == 0x5B:
            out, i = [], i + 1
            while True:
                i = self.skip(i)
                if i >= n:
                    return out, i, False
                if s[i] == 0x5D:
                    return out, i + 1, False
                v, i, _ = self.token(i)
                out.append(v)
        if c == 0x2F:
            j = i + 1
            while j < n and s[j] not in WS and s[j] not in DELIM:
                j += 1
            raw = s[i + 1:j].decode("latin-1")
            return Name(re.sub(r"#([0-9A-Fa-f]{2})", lambda m: chr(int(m.group(1), 16)), raw)), j, False
        if c in b")>]{}":                         # délimiteur isolé (flux abîmé)
            return chr(c), i + 1, True
        j = i
        while j < n and s[j] not in WS and s[j] not in DELIM:
            j += 1
        tok = s[i:j]
        if _NUM.match(tok):
            return (float(tok) if b"." in tok else int(tok)), j, False
        if tok in (b"true", b"false", b"null"):
            return {b"true": True, b"false": False, b"null": None}[tok], j, False
        return tok.decode("latin-1"), j, True

    def string(self, i):
        s, n = self.s, self.n
        out, depth, j = bytearray(), 1, i + 1
        while j < n:
            c = s[j]
            if c == 0x5C:
                j += 1
                if j >= n:
                    break
                e = s[j]
                if e in b"nrtbf":
                    out.append({110: 10, 114: 13, 116: 9, 98: 8, 102: 12}[e])
                    j += 1
                elif 0x30 <= e <= 0x37:
                    k = j
                    while k < n and k - j < 3 and 0x30 <= s[k] <= 0x37:
                        k += 1
                    out.append(int(s[j:k], 8) & 0xFF)
                    j = k
                elif e == 13:
                    j += 2 if s[j + 1:j + 2] == b"\n" else 1
                elif e == 10:
                    j += 1
                else:
                    out.append(e)
                    j += 1
                continue
            if c == 0x28:
                depth += 1
            elif c == 0x29:
                depth -= 1
                if depth == 0:
                    return bytes(out), j + 1, False
            out.append(c)
            j += 1
        return bytes(out), j, False

    def dictionary(self, i):
        out, key, i = {}, None, i + 2
        while True:
            i = self.skip(i)
            if i >= self.n:
                return out, i, False
            if self.s[i:i + 2] == b">>":
                return out, i + 2, False
            v, i, _ = self.token(i)
            if key is None:
                key = v
            else:
                out[key], key = v, None

    def inline_image(self, i, start):
        s, n = self.s, self.n
        d, key = {}, None
        while True:
            i = self.skip(i)
            if i >= n:
                return Op("BI", [d], start, n)
            v, j, isop = self.token(i)
            i = j
            if isop and v == "ID":
                break
            if key is None:
                key = v
            else:
                d[key], key = v, None
        data0, end = i + 1, None
        length = _inline_length(d)
        if length is not None:
            k = self.skip(data0 + length)
            if s[k:k + 2] == b"EI":
                end = k + 2
        k = data0
        while end is None:
            k = s.find(b"EI", k)
            if k < 0:
                end = n
            elif s[k - 1] in WS and (k + 2 >= n or s[k + 2] in WS or s[k + 2] in DELIM):
                end = k + 2
            else:
                k += 2
        return Op("BI", [d], start, end)

    def ops(self) -> list[Op]:
        out, args, start = [], [], None
        i = self.skip(0)
        while i < self.n:
            t0 = i
            v, i, isop = self.token(i)
            if not isop:
                start = t0 if start is None else start
                args.append(v)
            else:
                st = t0 if start is None else start
                if v == "BI":
                    op = self.inline_image(i, st)
                    i = op.end
                    out.append(op)
                else:
                    out.append(Op(v, args, st, i))
                args, start = [], None
            i = self.skip(i)
        for k, op in enumerate(out):
            op.index = k
        return out


def _inline_length(d):
    g = lambda *ks: next((d[k] for k in ks if k in d), None)
    if g("F", "Filter") not in (None, []):
        return None
    w, h = g("W", "Width"), g("H", "Height")
    if not isinstance(w, (int, float)) or not isinstance(h, (int, float)):
        return None
    if g("IM", "ImageMask") is True:
        bpc, comps = 1, 1
    else:
        bpc = g("BPC", "BitsPerComponent") or 8
        cs = g("CS", "ColorSpace")
        comps = {"G": 1, "DeviceGray": 1, "RGB": 3, "DeviceRGB": 3, "CMYK": 4, "DeviceCMYK": 4}.get(
            cs if isinstance(cs, str) else "", 1 if isinstance(cs, list) else None)
        if comps is None:
            return None
    return int(h) * ((int(w) * comps * int(bpc) + 7) // 8)


def _pdf_string(data: bytes) -> str:
    return "<" + data.hex().upper() + ">"


def _text_string(b: bytes) -> str:
    """Chaîne de texte PDF (UTF-16BE avec BOM, sinon PDFDocEncoding ≈ Latin-1)."""
    if b[:2] == b"\xfe\xff":
        return b[2:].decode("utf-16-be", "replace")
    if b[:3] == b"\xef\xbb\xbf":
        return b[3:].decode("utf-8", "replace")
    return b.decode("latin-1")


# --------------------------------------------------------------------------- #
# État graphique, styles, éléments
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class GState:
    ctm: tuple = I6
    fill: tuple = ()            # opérateurs bruts qui fixent la couleur de remplissage
    stroke: tuple = ()
    fill_rgb: tuple | None = (0.0, 0.0, 0.0)
    stroke_rgb: tuple | None = (0.0, 0.0, 0.0)
    lw: float = 1.0
    ca: float = 1.0
    CA: float = 1.0
    clip: tuple | None = None   # emprise de la découpe courante (espace PDF)
    font: str | None = None
    size: float = 0.0
    Tc: float = 0.0
    Tw: float = 0.0
    Tz: float = 100.0
    TL: float = 0.0
    Tr: int = 0
    Ts: float = 0.0


@dataclass(frozen=True)
class TextStyle:
    font: str                   # nom de ressource sur la page
    xref: int                   # objet police
    size: float
    Tc: float = 0.0
    Tw: float = 0.0
    Tz: float = 100.0
    Tr: int = 0
    Ts: float = 0.0
    fill: tuple = ()
    stroke: tuple = ()
    lw: float = 1.0
    ca: float = 1.0


@dataclass(eq=False)
class Glyph:
    text: str
    code: int | None
    origin: tuple               # espace PDF, avant déplacement par l'utilisateur
    adv: float                  # avance le long de la ligne de base (unités PDF)
    box: tuple
    style: TextStyle
    w_em: float = 0.0
    actual: bool = False        # texte donné par /ActualText (ligature « fi »…), à réécrire autour du glyphe


def _rgb(name, args):
    try:
        v = [float(x) for x in args if isinstance(x, (int, float))]
    except (TypeError, ValueError):
        return None
    if name in ("g", "G") or len(v) == 1:
        return (v[0],) * 3 if v else None
    if name in ("rg", "RG") or len(v) == 3:
        return tuple(v[:3])
    if name in ("k", "K") or len(v) == 4:
        c, m, y, k = v[:4]
        return (1 - min(1, c + k), 1 - min(1, m + k), 1 - min(1, y + k))
    return None


PAINT = {"S", "s", "f", "F", "f*", "B", "B*", "b", "b*", "n"}
PATH_BUILD = {"m", "l", "c", "v", "y", "h", "re"}
SHOW = {"Tj", "TJ", "'", '"'}


@dataclass(eq=False)
class Element:
    """Un objet dessiné : texte (un opérateur d'affichage), tracé, image, formulaire, dégradé, découpe."""
    page: "PageEditor"
    kind: str                   # text | path | image | form | shading | clip
    ops: list                   # indices des opérateurs qui le constituent
    bbox0: tuple                # emprise d'origine (espace PDF)
    gs: GState
    bt: int | None = None       # opérateur BT englobant (texte)
    scope: int = -1             # opérateur q englobant
    glyphs: list = field(default_factory=list)
    tm: tuple | None = None     # matrice de texte au début de l'opérateur
    adv_text: float = 0.0       # avance totale (espace texte) de l'opérateur
    stroke: bool = False
    fill: bool = False
    has_clip: bool = False
    xobject: int | None = None
    geom0: tuple | None = None  # tracé : emprise géométrique (sans l'épaisseur du trait)
    synthetic: dict | None = None   # ligne ajoutée par set_text (pas encore dans le flux)
    M: tuple = I6               # transformation demandée (espace PDF)
    deleted: bool = False
    color: tuple | None = None  # nouvelle couleur (r, g, b)
    fresh: bool = True          # texte : position fixée juste avant (Tm, Td…) et non héritée du précédent

    @property
    def id(self) -> str:
        if self.synthetic is not None:
            return f"n{self.synthetic['n']}"
        return f"{self.kind[0]}{self.ops[0]}"

    @property
    def bbox_dev(self) -> tuple:
        return rect_map(self.M, self.bbox0)

    @property
    def bbox(self) -> pymupdf.Rect:
        """Emprise en coordonnées de page (origine en haut à gauche, comme MuPDF et pdf.js)."""
        r = self.bbox_dev
        if self.gs.clip is not None and self.kind != "clip":
            c = rect_and(r, self.gs.clip)
            if c[0] <= c[2] and c[1] <= c[3]:
                r = c
        return pymupdf.Rect(rect_map(self.page.to_page, r))

    @property
    def text(self) -> str:
        return "".join(g.text for g in self.glyphs)

    def origin(self, g: Glyph) -> tuple:
        return tpt(self.M, *g.origin)

    def as_selection(self) -> "Selection":
        return Selection(self.page, [self])

    def replace(self, image):
        """Remplace l'image (fichier ou octets) ; elle garde sa place et sa taille."""
        if self.kind != "image" or not self.xobject:
            raise ValueError("replace() ne s'applique qu'à une image XObject")
        self.page.image_replacements.append((self.xobject, image))

    def __repr__(self):
        r = self.bbox
        extra = f" {self.text[:40]!r}" if self.kind == "text" else ""
        return f"<{self.id} {self.kind} ({r.x0:.1f},{r.y0:.1f},{r.x1:.1f},{r.y1:.1f}){extra}>"


class Selection(list):
    """Liste d'éléments sur laquelle on applique une même modification."""

    def __init__(self, page: "PageEditor", items=()):
        super().__init__(items)
        self.page = page

    @property
    def bbox(self) -> pymupdf.Rect:
        r = pymupdf.Rect()
        for e in self:
            r |= e.bbox
        return r

    def transform(self, m_page) -> "Selection":
        """Applique une matrice exprimée en coordonnées de page."""
        tp = self.page.to_page
        return self._transform_dev(mul(mul(tp, tuple(m_page)), inv(tp)))

    def _transform_dev(self, m) -> "Selection":
        for e in self.page._with_clips(self):
            e.M = mul(e.M, m)
        return self

    def move(self, dx: float = 0.0, dy: float = 0.0) -> "Selection":
        """Déplace (en points, coordonnées de page : dy > 0 vers le bas)."""
        return self.transform((1, 0, 0, 1, dx, dy))

    def scale(self, factor: float, about=None) -> "Selection":
        """Agrandit/réduit autour d'un point (par défaut le centre de la sélection)."""
        c = pymupdf.Point(about) if about is not None else (self.bbox.tl + self.bbox.br) / 2
        return self.transform((factor, 0, 0, factor, c.x * (1 - factor), c.y * (1 - factor)))

    def delete(self) -> "Selection":
        for e in self:
            e.deleted = True
        return self

    def set_color(self, rgb) -> "Selection":
        """Nouvelle couleur (r, g, b entre 0 et 1) pour le texte et les tracés."""
        for e in self:
            if e.kind in ("text", "path"):
                e.color = tuple(float(v) for v in rgb)
        return self

    def __add__(self, other):
        return Selection(self.page, list(self) + [e for e in other if e not in self])


# --------------------------------------------------------------------------- #
# Lignes et paragraphes
# --------------------------------------------------------------------------- #
MARKERS = set("•◦▪▫■□●○▸▹►▶➤➢→–—-*·✓✔❖◆◇")


@dataclass(eq=False)
class TextLine:
    runs: list                  # éléments texte, dans l'ordre de lecture
    marker: Element | None = None
    trail: list = field(default_factory=list)   # espaces seules après la fin de ligne (LibreOffice)

    def glyphs(self):
        for r in self.runs:
            for g in r.glyphs:
                yield g, r

    @property
    def u(self):
        return self.runs[0].page._dir(self.runs[0])

    @property
    def start(self):
        g, r = next(self.glyphs())
        return r.origin(g)

    def items(self) -> list[tuple]:
        """[(caractère, position le long de la ligne, glyphe ou None, repositionné ?, implicite ?)]

        « Repositionné » : premier caractère d'un opérateur précédé d'un Tm/Td… (et non simple
        suite du précédent). Les espaces absents du flux (simple saut de position) sont ajoutés,
        avec la position où ils commencent : leur largeur réelle est l'écart jusqu'au suivant."""
        out, prev_end, u = [], None, self.u
        x0 = None
        for g, r in self.glyphs():
            a = dot(r.origin(g), u)
            x0 = a if x0 is None else x0
            if prev_end is not None and out and out[-1][0] != " " and not g.text.startswith(" "):
                if a - prev_end > 0.15 * g.style.size * self.runs[0].page._scale(r):
                    out.append((" ", prev_end - x0, None, False, True))
            for k, ch in enumerate(g.text or "\ufffd"):
                out.append((ch, a - x0 + g.adv * k / max(1, len(g.text)), g if k == 0 else None,
                            k == 0 and g is r.glyphs[0] and r.fresh, False))
            prev_end = a + g.adv
        return out

    @property
    def text(self) -> str:
        return "".join(c for c, *_ in self.items())

    @property
    def x0(self):
        return dot(self.start, self.u)

    @property
    def x1(self):
        last = None
        for g, r in self.glyphs():
            if not g.text.isspace():
                last = (g, r)
        g, r = last or next(self.glyphs())
        return dot(r.origin(g), self.u) + g.adv

    @property
    def base(self):
        u = self.u
        return dot(self.start, (u[1], -u[0]))    # distance vers le bas de la page

    @property
    def elements(self):
        return ([self.marker] if self.marker else []) + list(self.runs) + list(self.trail)


@dataclass(eq=False)
class TextBlock:
    """Paragraphe : lignes de même police, même colonne, interligne régulier."""
    page: "PageEditor"
    lines: list
    anchor: int = -1            # opérateur après lequel les nouvelles lignes sont écrites
    _width: float | None = None

    # -- géométrie ---------------------------------------------------------
    @property
    def u(self):
        return self.lines[0].u

    @property
    def v(self):
        u = self.u
        return (u[1], -u[0])

    @property
    def style(self) -> TextStyle:
        count = {}
        for ln in self.lines:
            for g, _ in ln.glyphs():
                count[g.style] = count.get(g.style, 0) + 1
        return max(count, key=count.get)

    @property
    def leading(self) -> float | None:
        if len(self.lines) < 2:
            return None
        return (self.lines[-1].base - self.lines[0].base) / (len(self.lines) - 1)

    @property
    def x_first(self):
        return self.lines[0].x0

    @property
    def x_cont(self):
        return self.lines[1].x0 if len(self.lines) > 1 else self.lines[0].x0

    @property
    def elements(self) -> Selection:
        return Selection(self.page, [e for ln in self.lines for e in ln.elements])

    @property
    def bbox(self) -> pymupdf.Rect:
        return self.elements.bbox

    @property
    def width(self) -> float:
        """Largeur de colonne : règles et lignes de la même colonne, bornée par la composition d'origine."""
        if self._width is None:
            self._width = self.page._column_width(self)
        return self._width

    @property
    def breaks(self) -> list[str]:
        """Pour chaque fin de ligne : '\\n' (retour voulu) ou ' ' (retour automatique)."""
        out, width = [], self.width
        for k, (a, b) in enumerate(zip(self.lines, self.lines[1:])):
            first = b.text.split(" ")[0] if b.text else ""
            g, r = next(b.glyphs())
            used = a.x1 - (self.x_first if k == 0 else self.x_cont)
            avail = width - ((self.x_first - self.x_cont) if k == 0 else 0)
            fits = used + self.page._measure(" " + first, g.style, self.page._scale(r)) <= avail - 0.5
            out.append("\n" if fits else " ")
        return out

    @property
    def text(self) -> str:
        out = self.lines[0].text
        for br, ln in zip(self.breaks, self.lines[1:]):
            out += br + ln.text
        return out

    def __repr__(self):
        return f"<TextBlock {len(self.lines)} ligne(s) {self.text[:50]!r}>"

    # -- modifications -----------------------------------------------------
    def delete(self, flow: bool = False, flow_until: float | None = None) -> float:
        """Supprime le paragraphe. flow=True remonte ce qui suit dans la colonne. Renvoie le décalage."""
        shift = 0.0
        if flow:
            above, el = self.page._prev_bottom(self)
            prev_line = self.page._line_of(el) if el is not None and el.kind == "text" else None
            below = self.page.below(self, until=flow_until)
            nxt = min(below, key=lambda e: e.bbox.y0, default=None)
            if prev_line is not None:              # de ligne de base à ligne de base
                shift = self.lines[-1].base - prev_line.base
            elif above is not None:
                shift = self.bbox.y1 - above
            elif nxt is not None:                  # rien au-dessus : la suite prend sa place
                next_line = self.page._line_of(nxt) if nxt.kind == "text" else None
                shift = (next_line.base - self.lines[0].base if next_line is not None
                         else nxt.bbox.y0 - self.bbox.y0)
        self.elements.delete()
        if flow and shift:
            below.move(dy=-shift)
        return -shift

    def set_text(self, text: str, width: float | None = None, align: str | None = None,
                 flow: bool = False, flow_until: float | None = None, wrap: bool = True,
                 _force: bool = False) -> float:
        """Réécrit le paragraphe et le recompose dans la même police.

        - Les lignes inchangées gardent leurs opérateurs d'origine (octets identiques).
        - Les caractères inchangés gardent leur style (gras, couleur…) : ce qui est inséré prend
          le style du caractère voisin.
        - `width` : largeur de colonne (déduite de la page si absente). `wrap=False` : une ligne
          par '\\n', sans recomposition.
        - `flow=True` : décale ce qui suit dans la colonne si le nombre de lignes change
          (jusqu'à `flow_until`, ordonnée de page). Renvoie le décalage vertical en points.
        """
        return self.page._set_block_text(self, text, width, align, flow, flow_until, wrap, _force)


# --------------------------------------------------------------------------- #
# Document et page
# --------------------------------------------------------------------------- #
class PdfEditor:
    def __init__(self, source, font_dirs=None):
        self.doc = source if isinstance(source, pymupdf.Document) else pymupdf.open(source)
        self.engine = PdfTextEngine(self.doc, font_dirs=font_dirs, detect=False)
        self._pages: dict[int, PageEditor] = {}
        self._font_info: dict[int, dict] = {}

    @property
    def warnings(self):
        return self.engine.warnings

    def __getitem__(self, pno: int) -> "PageEditor":
        if pno not in self._pages:
            self._pages[pno] = PageEditor(self, pno)
        return self._pages[pno]

    def font_info(self, xref: int) -> dict:
        """Police : analyse du moteur texte + table code -> texte + ascendante/descendante."""
        if xref not in self._font_info:
            doc, sf = self.doc, self.engine.font(xref)
            text_of = {}
            if sf.subtype in ("Type1", "MMType1", "TrueType", "Type3"):
                table, _ = _simple_encoding(doc, xref, sf.subtype)
                text_of.update(table)
            kind, tu = doc.xref_get_key(xref, "ToUnicode")
            if kind == "xref":
                try:
                    text_of.update(_parse_tounicode(doc.xref_stream(int(tu.split()[0])).decode("latin-1")))
                except Exception:
                    pass
            desc = _descendant(doc, xref) or xref
            asc = _resolve(doc, desc, "FontDescriptor/Ascent")
            dsc = _resolve(doc, desc, "FontDescriptor/Descent")
            try:
                asc, dsc = float(asc) / 1000, float(dsc) / 1000
            except (TypeError, ValueError):
                asc, dsc = 0.8, -0.2
            if not (0.3 < asc < 2.0) or not (-1.0 < dsc <= 0.0):
                asc, dsc = 0.8, -0.2
            if sf.subtype in ("Type1", "TrueType") and sf.has_tounicode and re.match(r"[A-Z]{6}\+", (
                    doc.xref_get_key(xref, "BaseFont")[1] or "").lstrip("/")):
                # Sous-ensemble à encodage maison (ReportLab, Word…) : seuls les codes déclarés dans
                # ToUnicode désignent un glyphe connu ; l'encodage par défaut ne veut rien dire.
                sf.code_of = {t: c for t, c in sf.code_of.items() if c in sf.tu_codes}
                sf.cmap = {}
            self._font_info[xref] = dict(sf=sf, text_of=text_of, asc=asc, desc=dsc)
        return self._font_info[xref]

    def save(self, path, **kwargs):
        eng = self.engine
        eng._subset_fallbacks()
        cache, tounicode = {}, {}
        for pe in self._pages.values():
            pe._write(cache, tounicode)
        eng._write_tounicode(tounicode)
        for pe in self._pages.values():
            pe._replace_images()
        self.doc.save(path, garbage=3, deflate=True, **kwargs)


class PageEditor:
    def __init__(self, editor: PdfEditor, pno: int):
        self.editor, self.doc, self.pno = editor, editor.doc, pno
        page = self.doc[pno]
        self.page_xref = page.xref
        self.to_page = tuple(page.transformation_matrix)
        self.from_page = inv(self.to_page)
        self.data = b"\n".join(self.doc.xref_stream(x) or b"" for x in page.get_contents())
        self.ops = _Lexer(self.data).ops()
        self.elements: list[Element] = []
        self.image_replacements = []
        self.q_end: dict[int, int] = {}
        self.state_after: dict[int, GState] = {}
        self.show: dict[int, Element] = {}
        self._res_cache: dict = {}
        self._new_count = 0
        self._interpret()
        self.lines: list[TextLine] = self._build_lines()
        self.blocks: list[TextBlock] = self._build_blocks()

    # -- accès simples -------------------------------------------------------
    @property
    def images(self) -> list[Element]:
        return [e for e in self.elements if e.kind == "image" and not e.deleted]

    @property
    def paths(self) -> list[Element]:
        return [e for e in self.elements if e.kind == "path" and not e.deleted]

    @property
    def texts(self) -> list[Element]:
        return [e for e in self.elements if e.kind == "text" and not e.deleted]

    def find(self, text: str) -> TextBlock:
        """Paragraphe qui contient `text` (espaces et retours à la ligne ignorés)."""
        found = self.find_all(text)
        if not found:
            raise KeyError(f"Aucun paragraphe ne contient {text!r}")
        return found[0]

    def find_all(self, text: str) -> list[TextBlock]:
        key = re.sub(r"\s+", " ", text).strip()
        return [b for b in self.blocks if key in re.sub(r"\s+", " ", b.text)]

    def find_line(self, text: str) -> tuple[TextBlock, int]:
        for b in self.blocks:
            for k, ln in enumerate(b.lines):
                if text in ln.text:
                    return b, k
        raise KeyError(f"Aucune ligne ne contient {text!r}")

    def set_line(self, text_in_line: str, new_text: str, align: str | None = None) -> None:
        """Remplace une seule ligne (sans recomposer le reste du paragraphe)."""
        blk, k = self.find_line(text_in_line)
        lines = [ln.text for ln in blk.lines]
        lines[k] = new_text
        blk.set_text("\n".join(lines), wrap=False, align=align)

    def select(self, rect=None, kinds=None, inside=True, exclude=()) -> Selection:
        """Éléments dans (inside=True) ou touchant (inside=False) un rectangle de page."""
        r = pymupdf.Rect(rect) if rect is not None else None
        kinds = {kinds} if isinstance(kinds, str) else set(kinds or ())
        ex = {id(e) for e in exclude}
        out = []
        for e in self.elements:
            if e.deleted or e.kind == "clip" or id(e) in ex or (kinds and e.kind not in kinds):
                continue
            b = e.bbox
            if r is None or (r.contains(b) if inside else r.intersects(b)):
                out.append(e)
        return Selection(self, out)

    def below(self, ref, until: float | None = None) -> Selection:
        """Tout ce qui est entièrement sous `ref` (paragraphe, élément ou rectangle) dans sa colonne."""
        if isinstance(ref, Element):
            own, r = {id(ref)}, ref.bbox
        elif hasattr(ref, "elements"):            # TextBlock ou _Frozen
            own, r = set(map(id, ref.elements)), ref.bbox
        else:
            own, r = set(), pymupdf.Rect(ref)
        out = []
        for e in self.elements:
            if e.deleted or e.kind == "clip" or id(e) in own:
                continue
            b = e.bbox
            if b.y0 >= r.y1 - 0.5 and b.x1 > r.x0 and b.x0 < r.x1 and (until is None or b.y0 < until):
                out.append(e)
        return Selection(self, out)

    # -- interprétation du flux --------------------------------------------
    def _res(self, cat: str, name: str):
        key = (cat, name)
        if key not in self._res_cache:
            doc, x, val = self.doc, self.page_xref, None
            for _ in range(32):                    # ressources héritées des nœuds parents
                kind, v = doc.xref_get_key(x, f"Resources/{cat}/{name}")
                if kind != "null":
                    val = (kind, v)
                    break
                if doc.xref_get_key(x, "Resources")[0] != "null":
                    break
                kind, p = doc.xref_get_key(x, "Parent")
                if kind != "xref":
                    break
                x = int(p.split()[0])
            self._res_cache[key] = val
        return self._res_cache[key]

    def _xref_res(self, cat, name) -> int | None:
        r = self._res(cat, name)
        return int(r[1].split()[0]) if r and r[0] == "xref" else None

    def _extgstate(self, name, gs: GState) -> GState:
        out = {}
        for k in ("ca", "CA"):
            r = self._res("ExtGState", f"{name}/{k}")
            if r and r[0] in ("int", "float"):
                out[k] = float(r[1])
        lw = self._res("ExtGState", f"{name}/LW")
        if lw and lw[0] in ("int", "float"):
            out["lw"] = float(lw[1])
        return dc_replace(gs, **out) if out else gs

    def _scale(self, el: Element) -> float:
        m = mul(el.tm, el.gs.ctm) if el.tm else el.gs.ctm
        return math.hypot(m[0], m[1])

    def _dir(self, el: Element):
        m = mul(el.tm, el.gs.ctm) if el.tm else el.gs.ctm
        n = math.hypot(m[0], m[1]) or 1.0
        return (m[0] / n, m[1] / n)

    def _interpret(self):
        gs, stack, qstack = GState(), [], []
        bt, tm, tlm = None, I6, I6
        path_ops, path_pts, clip = [], [], False
        fresh, marked = True, []                 # marked : contenu marqué ouvert (ActualText éventuel)
        for op in self.ops:
            n, a = op.name, op.args
            raw = self.data[op.start:op.end].decode("latin-1")
            scope = qstack[-1] if qstack else -1
            try:
                if n == "q":
                    stack.append(gs)
                    qstack.append(op.index)
                elif n == "Q":
                    if stack:
                        gs = stack.pop()
                        self.q_end[qstack.pop()] = op.index
                elif n == "cm" and len(a) == 6:
                    gs = dc_replace(gs, ctm=mul(tuple(float(x) for x in a), gs.ctm))
                elif n == "w":
                    gs = dc_replace(gs, lw=float(a[0]))
                elif n == "gs":
                    gs = self._extgstate(a[0], gs)
                elif n in ("g", "rg", "k"):
                    gs = dc_replace(gs, fill=(raw,), fill_rgb=_rgb(n, a))
                elif n in ("G", "RG", "K"):
                    gs = dc_replace(gs, stroke=(raw,), stroke_rgb=_rgb(n, a))
                elif n == "cs":
                    gs = dc_replace(gs, fill=(raw,), fill_rgb=(0.0, 0.0, 0.0))
                elif n == "CS":
                    gs = dc_replace(gs, stroke=(raw,), stroke_rgb=(0.0, 0.0, 0.0))
                elif n in ("sc", "scn"):
                    gs = dc_replace(gs, fill=gs.fill[:1] + (raw,), fill_rgb=_rgb(n, a))
                elif n in ("SC", "SCN"):
                    gs = dc_replace(gs, stroke=gs.stroke[:1] + (raw,), stroke_rgb=_rgb(n, a))
                elif n == "BT":
                    bt, tm, tlm, fresh = op.index, I6, I6, True
                elif n in ("BMC", "BDC"):
                    props = a[1] if n == "BDC" and len(a) > 1 and isinstance(a[1], dict) else {}
                    at = props.get("ActualText")
                    marked.append(dict(text=_text_string(at), glyphs=[]) if isinstance(at, bytes) else None)
                elif n == "EMC":
                    mc = marked.pop() if marked else None
                    if mc and len(mc["glyphs"]) == 1 and mc["text"]:
                        g = mc["glyphs"][0]          # un seul glyphe pour ce texte : ligature, symbole…
                        g.text, g.actual = mc["text"], True
                elif n == "ET":
                    bt = None
                    self.state_after[op.index] = gs
                elif n == "Tf":
                    gs = dc_replace(gs, font=str(a[0]), size=float(a[1]))
                elif n in ("Tc", "Tw", "Tz", "TL", "Ts"):
                    gs = dc_replace(gs, **{n: float(a[0])})
                elif n == "Tr":
                    gs = dc_replace(gs, Tr=int(a[0]))
                elif n in ("Td", "TD"):
                    if n == "TD":
                        gs = dc_replace(gs, TL=-float(a[1]))
                    tlm = mul((1, 0, 0, 1, float(a[0]), float(a[1])), tlm)
                    tm, fresh = tlm, True
                elif n == "Tm":
                    tlm = tm = tuple(float(x) for x in a)
                    fresh = True
                elif n == "T*":
                    tlm = mul((1, 0, 0, 1, 0, -gs.TL), tlm)
                    tm, fresh = tlm, True
                elif n in SHOW:
                    if n in ("'", '"'):
                        if n == '"':
                            gs = dc_replace(gs, Tw=float(a[0]), Tc=float(a[1]))
                        tlm = mul((1, 0, 0, 1, 0, -gs.TL), tlm)
                        tm, fresh = tlm, True
                    items = a[0] if n == "TJ" and a and isinstance(a[0], list) else a[-1:]
                    tm = self._show_text(op, gs, tm, items, bt, scope)
                    el = self.show.get(op.index)
                    if el is not None:
                        el.fresh = fresh
                        for mc in marked:
                            if mc is not None:
                                mc["glyphs"] += el.glyphs
                    fresh = False
                elif n in PATH_BUILD:
                    v = [float(x) for x in a]
                    if n == "re":
                        x, y, w, h = v
                        pts = [(x, y), (x + w, y), (x + w, y + h), (x, y + h)]
                    else:
                        pts = list(zip(v[0::2], v[1::2]))
                    path_ops.append(op.index)
                    path_pts += [tpt(gs.ctm, *p) for p in pts]
                elif n in ("W", "W*"):
                    clip = True
                    path_ops.append(op.index)
                elif n in PAINT:
                    path_ops.append(op.index)
                    if path_pts:
                        bb = bbox_of(path_pts)
                        stroke = n in ("S", "s", "B", "B*", "b", "b*")
                        fill = n not in ("S", "s", "n")
                        if stroke:
                            hw = gs.lw * math.sqrt(abs(gs.ctm[0] * gs.ctm[3] - gs.ctm[1] * gs.ctm[2])) / 2
                            bb = (bb[0] - hw, bb[1] - hw, bb[2] + hw, bb[3] + hw)
                        if n != "n" or clip:
                            self.elements.append(Element(self, "path" if n != "n" else "clip", path_ops, bb, gs,
                                                         scope=scope, stroke=stroke, fill=fill, has_clip=clip,
                                                         geom0=bbox_of(path_pts)))
                        if clip:
                            gs = dc_replace(gs, clip=rect_and(gs.clip, bbox_of(path_pts)))
                    path_ops, path_pts, clip = [], [], False
                elif n == "Do":
                    xref = self._xref_res("XObject", a[0])
                    sub = self.doc.xref_get_key(xref, "Subtype")[1] if xref else None
                    if sub == "/Form":
                        bb = _parse_numbers_array(self.doc.xref_get_key(xref, "BBox")[1] or "[0 0 1 1]")
                        m = self.doc.xref_get_key(xref, "Matrix")
                        fm = tuple(_parse_numbers_array(m[1])) if m[0] == "array" else I6
                        box = rect_map(mul(fm, gs.ctm), tuple(bb[:4]))
                        self.elements.append(Element(self, "form", [op.index], box, gs, scope=scope, xobject=xref))
                    else:
                        self.elements.append(Element(self, "image", [op.index], rect_map(gs.ctm, (0, 0, 1, 1)),
                                                     gs, scope=scope, xobject=xref))
                elif n == "BI":
                    self.elements.append(Element(self, "image", [op.index], rect_map(gs.ctm, (0, 0, 1, 1)), gs, scope=scope))
                elif n == "sh":
                    pr = rect_map(self.from_page, tuple(self.doc[self.pno].rect))
                    self.elements.append(Element(self, "shading", [op.index], gs.clip or pr, gs, scope=scope))
            except (ValueError, TypeError, IndexError, KeyError):
                continue                           # opérateur malformé : ignoré, recopié tel quel

    def _show_text(self, op: Op, gs: GState, tm, items, bt, scope):
        fx = self._xref_res("Font", gs.font) if gs.font else None
        if fx is None:
            return tm
        fi = self.editor.font_info(fx)
        sf, text_of = fi["sf"], fi["text_of"]
        Th, Tfs = gs.Tz / 100.0, gs.size
        style = TextStyle(gs.font, fx, Tfs, gs.Tc, gs.Tw, gs.Tz, gs.Tr, gs.Ts, gs.fill, gs.stroke, gs.lw, gs.ca)
        tm0, glyphs = tm, []
        nb = sf.code_bytes
        total = 0.0
        for it in items:
            if isinstance(it, (int, float)):
                tx = -float(it) / 1000 * Tfs * Th
                tm, total = mul((1, 0, 0, 1, tx, 0), tm), total + tx
                continue
            if not isinstance(it, bytes):
                continue
            m = mul(tm, gs.ctm)
            for k in range(0, len(it) - nb + 1, nb):
                code = int.from_bytes(it[k:k + nb], "big")
                w0 = sf.widths.get(code, sf.default_width)
                trm = mul((Tfs * Th, 0, 0, Tfs, 0, gs.Ts), mul(tm, gs.ctm))
                tx = (w0 * Tfs + gs.Tc + (gs.Tw if nb == 1 and code == 32 else 0)) * Th
                ulen = math.hypot(m[0], m[1])
                t = text_of.get(code, "\ufffd")
                glyphs.append(Glyph(t, code, tpt(trm, 0, 0), tx * ulen, rect_map(trm, (0, fi["desc"], w0, fi["asc"])),
                                    style, w0))
                if sf.gid_is_code:
                    sf.observed.setdefault(t, code)
                sf.observed_adv.setdefault(t, w0)
                tm, total = mul((1, 0, 0, 1, tx, 0), tm), total + tx
        bb = rect_or([g.box for g in glyphs]) or (tpt(mul(tm0, gs.ctm), 0, 0) * 2)
        el = Element(self, "text", [op.index], bb, gs, bt=bt, scope=scope, glyphs=glyphs, tm=tm0, adv_text=total)
        self.elements.append(el)
        self.show[op.index] = el
        return tm

    # -- lignes et paragraphes ------------------------------------------------
    def _build_lines(self) -> list[TextLine]:
        runs = [e for e in self.elements if e.kind == "text" and e.glyphs and e.text.strip()]
        rows = []
        for r in sorted(runs, key=lambda e: (self._base(e), self._along(e))):
            u, size = self._dir(r), r.glyphs[0].style.size * self._scale(r)
            for row in rows:
                if dot(row["u"], u) > 0.999 and abs(row["base"] - self._base(r)) < 0.3 * min(size, row["size"]):
                    row["runs"].append(r)
                    break
            else:
                rows.append(dict(u=u, base=self._base(r), size=size, runs=[r]))
        lines = []
        for row in rows:
            cur, end = [], -1e9
            for r in sorted(row["runs"], key=self._along):
                a0 = self._along(r)
                size = r.glyphs[0].style.size * self._scale(r)
                if cur and a0 - end > 2.5 * size:     # grand blanc : autre colonne (date à droite…)
                    lines.append(cur)
                    cur, end = [], -1e9
                cur.append(r)
                end = max(end, a0 + sum(g.adv for g in r.glyphs))
            if cur:
                lines.append(cur)
        out = []
        for runs_ in lines:
            ln = TextLine(runs_)
            r0 = runs_[0]
            if len(runs_) > 1 and len(r0.glyphs) == 1 and (r0.text in MARKERS or not r0.text.isalnum()):
                gap = self._along(runs_[1]) - (self._along(r0) + r0.glyphs[0].adv)
                if gap > 0.2 * r0.glyphs[0].style.size * self._scale(r0):
                    ln.marker, ln.runs = r0, runs_[1:]
            out.append(ln)
        # Opérateurs qui n'affichent qu'une espace (Chrome : un Tj par glyphe) : rattachés à la
        # ligne qu'ils séparent, pour être réécrits, déplacés ou supprimés avec elle.
        for r in self.elements:
            if r.kind != "text" or not r.glyphs or r.text.strip():
                continue
            a, u = self._along(r), self._dir(r)
            for ln in out:
                r0, r1 = ln.runs[0], ln.runs[-1]
                size = r0.glyphs[0].style.size * self._scale(r0)
                if dot(self._dir(r0), u) < 0.999 or abs(self._base(r0) - self._base(r)) > 0.3 * size:
                    continue
                end = dot(r1.origin(r1.glyphs[-1]), u) + r1.glyphs[-1].adv    # TJ : avec ses décalages
                if self._along(r0) < a < end:
                    ln.runs = sorted(ln.runs + [r], key=self._along)
                    break
                if end - 0.1 * size <= a < end + size:      # juste après la fin : suit la ligne
                    ln.trail.append(r)
                    break
        out.sort(key=lambda ln: (ln.base, ln.x0))
        return out

    def _base(self, el: Element) -> float:
        u = self._dir(el)
        return dot(el.origin(el.glyphs[0]), (u[1], -u[0]))

    def _along(self, el: Element) -> float:
        return dot(el.origin(el.glyphs[0]), self._dir(el))

    def _build_blocks(self) -> list[TextBlock]:
        blocks: list[TextBlock] = []
        for ln in self.lines:
            st = self._dominant(ln)
            size = st.size * self._scale(ln.runs[0])
            target = None
            for b in reversed(blocks[-12:]):
                last = b.lines[-1]
                if ln.marker or dot(b.u, ln.u) < 0.999 or self._dominant(last).xref != st.xref \
                        or abs(self._dominant(last).size - st.size) > 0.01:
                    continue
                d = ln.base - last.base
                lead = b.leading
                ok_d = (0.9 * size <= d <= 2.1 * size) if lead is None else abs(d - lead) <= 0.12 * lead
                if ok_d and abs(ln.x0 - (b.x_cont if len(b.lines) > 1 else b.x_first)) < 1.0:
                    target = b
                    break
            if target:
                target.lines.append(ln)
            else:
                blocks.append(TextBlock(self, [ln]))
        for b in blocks:
            first = b.lines[0].runs[0]
            b.anchor = self._et_of(first.bt) if first.bt is not None else first.ops[0]
        return blocks

    def _et_of(self, bt: int) -> int:
        for op in self.ops[bt:]:
            if op.name == "ET":
                return op.index
        return len(self.ops) - 1

    @staticmethod
    def _dominant(ln: TextLine) -> TextStyle:
        count = {}
        for g, _ in ln.glyphs():
            count[g.style] = count.get(g.style, 0) + 1
        return max(count, key=count.get)

    # -- mesures --------------------------------------------------------------
    def _plan_char(self, ch: str, st: TextStyle):
        """-> (cible, code, largeur en em, échelle horizontale) pour écrire `ch` dans le style `st`."""
        eng = self.editor.engine
        sf = self.editor.font_info(st.xref)["sf"]
        hit = sf.lookup(ch)
        if hit:
            kind, code = hit
            if kind == "src":
                return ("src", st.xref), code, sf.widths.get(code, sf.default_width), 1.0
            return ("emb", st.xref), code, sf.adv_em.get(code, 0.5), 1.0
        fb = eng._fallback(st.xref)
        if fb and ord(ch[0]) in fb.cmap and len(ch) == 1:
            gid = fb.cmap[ord(ch)]
            fb.needed.add(gid)
            return ("fb", st.xref), gid, fb.hmtx.get(gid, 0) / fb.upem, fb.hscale
        if ch.isspace():
            return ("virtual",), None, 0.25, 1.0
        eng.warnings.append(f"Caractère {ch!r} introuvable dans toutes les polices disponibles")
        return None, None, 0.0, 1.0

    def _adv(self, ch: str, st: TextStyle) -> float:
        """Avance d'un caractère en unités d'espace texte."""
        target, code, w, hs = self._plan_char(ch, st)
        if target is None:
            return 0.0
        sp = st.Tw if (ch == " " and target[0] == "src" and self.editor.font_info(st.xref)["sf"].code_bytes == 1) else 0
        return (w * st.size + st.Tc + sp) * st.Tz / 100 * hs

    def _measure(self, text: str, st: TextStyle, scale: float = 1.0) -> float:
        return sum(self._adv(c, st) for c in text) * scale

    def _column_width(self, b: TextBlock) -> float:
        """Largeur disponible pour le paragraphe, déduite de la page."""
        x_left = b.x_cont if len(b.lines) > 1 else b.x_first
        ends = [ln.x1 for ln in b.lines]
        lo = max(e - (b.x_first if k == 0 else b.x_cont) for k, e in enumerate(ends))
        sc = self._scale(b.lines[0].runs[0])
        hi = math.inf
        for k, (a, c) in enumerate(zip(b.lines, b.lines[1:])):
            first = c.text.split(" ")[0]
            w = a.x1 - (b.x_first if k == 0 else b.x_cont)
            hi = min(hi, w + self._measure(" " + first, next(c.glyphs())[0].style, sc))
        # Bord droit de la colonne : filets horizontaux qui commencent dans la colonne, et lignes
        # de texte alignées sur le même bord gauche.
        u, v = b.u, b.v
        top, bottom = b.lines[0].base, b.lines[-1].base
        right, best = None, math.inf
        for e in self.elements:                   # filet le plus proche (souvent celui du titre de section)
            if e.deleted or e.kind != "path":
                continue
            gd = rect_map(e.M, e.geom0)
            a0, a1 = sorted(dot(p, u) for p in ((gd[0], gd[1]), (gd[2], gd[3])))
            d0, d1 = sorted(dot(p, v) for p in ((gd[0], gd[1]), (gd[2], gd[3])))
            if d1 - d0 < 2.0 and a1 - a0 > 20 and x_left - 25 <= a0 <= x_left + lo and a1 > x_left + lo / 2:
                dist = max(top - d1, d0 - bottom, 0.0)
                if dist < best:
                    best, right = dist, a1
        if right is not None:
            return max(right - x_left, lo)
        body = [ln.x1 for ln in b.lines[:-1]]
        if len(b.lines) >= 3 and max(body) - min(body) < 0.6:
            return lo                             # justifié : la largeur est celle des lignes pleines
        own = set(map(id, b.lines))               # pas de filet : lignes alignées sur le même bord gauche
        peers = [ln.x1 for ln in self.lines if id(ln) not in own and abs(ln.x0 - x_left) < 1.0
                 and dot(ln.u, u) > 0.999]
        if peers and max(peers) - x_left > lo:
            return max(peers) - x_left
        if len(b.lines) > 1:
            return hi - 0.01 if lo <= hi - 0.01 < math.inf else lo
        return math.inf                           # ligne isolée : pas de retour automatique

    def _line_of(self, el: Element) -> TextLine | None:
        for b in self.blocks:
            for ln in b.lines:
                if el in ln.runs or el is ln.marker:
                    return ln
        return None

    def _prev_bottom(self, b: TextBlock):
        """(ordonnée du bas, élément) de ce qui précède le paragraphe dans sa colonne."""
        r, best, best_el = b.bbox, None, None
        own = set(map(id, b.elements))
        for e in self.elements:
            if e.deleted or e.kind == "clip" or id(e) in own:
                continue
            eb = e.bbox
            if eb.y1 <= r.y0 + 0.5 and eb.x1 > r.x0 and eb.x0 < r.x1 and (eb.y1 - eb.y0) < 0.5 * (self.doc[self.pno].rect.height):
                if best is None or eb.y1 > best:
                    best, best_el = eb.y1, e
        return best, best_el

    def _with_clips(self, sel) -> list[Element]:
        """Ajoute les découpes dont tout le contenu est sélectionné (une photo et son masque rond…)."""
        chosen = {id(e) for e in sel}
        out = list(sel)
        for c in self.elements:
            if c.kind != "clip" or id(c) in chosen:
                continue
            end = self.q_end.get(c.scope, len(self.ops)) if c.scope >= 0 else len(self.ops)
            inside = [e for e in self.elements if e.kind != "clip" and c.ops[-1] < e.ops[0] < end]
            if inside and all(id(e) in chosen for e in inside):
                out.append(c)
        return out

    # -- réécriture d'un paragraphe ----------------------------------------
    def _set_block_text(self, b: TextBlock, text: str, width, align, flow, flow_until, wrap, force=False) -> float:
        width = width or b.width
        old_lines = list(b.lines)
        sc = self._scale(old_lines[0].runs[0])
        st0 = b.style
        # 1. styles par caractère, hérités de l'ancien texte
        old_chars, old_styles = [], []
        for k, ln in enumerate(old_lines):
            if k:
                old_chars.append(b.breaks[k - 1])
                old_styles.append(old_styles[-1] if old_styles else st0)
            old_chars.append(ln.text)
            old_styles += self._line_styles(ln)
        new_text = text.replace("\r", "").replace("\t", " ")      # espaces multiples conservés (« a  ·  b »)
        old_text = "".join(old_chars)
        new_styles: list = [None] * len(new_text)
        sm = difflib.SequenceMatcher(None, old_text, new_text, autojunk=False)
        for tag, i1, i2, j1, j2 in sm.get_opcodes():
            if tag == "equal":
                new_styles[j1:j2] = old_styles[i1:i2]
            elif j2 > j1:
                if tag == "replace":
                    s = old_styles[i1]
                elif i1 > 0 and not old_text[i1 - 1].isspace():
                    s = old_styles[i1 - 1]
                elif i1 < len(old_styles):
                    s = old_styles[i1]
                else:
                    s = old_styles[-1] if old_styles else st0
                new_styles[j1:j2] = [s] * (j2 - j1)

        # 2. composition (largeurs réelles de chaque police)
        new_lines = []                        # [(texte, styles, dernière ligne du paragraphe ?)]
        indent0 = b.x_first - b.x_cont if len(old_lines) > 1 else 0.0

        def avail():
            return width - (indent0 if not new_lines else 0.0)

        # Une ligne identique à une ligne d'origine tient forcément : sa largeur réelle (crénage,
        # ligatures…) prime sur la largeur recalculée glyphe par glyphe.
        old_width = {ln.text.strip(): ln.x1 - ln.x0 for ln in old_lines}

        def line_w(seg, measured):
            return old_width.get(seg.strip(), measured)

        pos = 0
        for para in new_text.split("\n"):
            pst = new_styles[pos:pos + len(para)]
            pos += len(para) + 1
            if not wrap:
                new_lines.append((para, pst, True))
                continue
            cur, cur_w = None, 0.0
            for m in re.finditer(r"\S+", para):
                s0, s1 = m.span()
                ww = sum(self._adv(para[i], pst[i]) for i in range(s0, s1)) * sc
                if cur is None:
                    cur, cur_w = [s0, s1], ww
                    continue
                gap = sum(self._adv(para[i], pst[i]) for i in range(cur[1], s0)) * sc
                if line_w(para[cur[0]:s1], cur_w + gap + ww) > avail() + 1e-6:
                    new_lines.append((para[cur[0]:cur[1]], pst[cur[0]:cur[1]], False))
                    cur, cur_w = [s0, s1], ww
                else:
                    cur[1], cur_w = s1, cur_w + gap + ww
            if cur is None:
                new_lines.append(("", [], True))
            else:
                new_lines.append((para[cur[0]:cur[1]], pst[cur[0]:cur[1]], True))

        # 3. géométrie
        lead = b.leading or self._learned_leading(st0) or (st0.size * 1.2 * sc)
        u, v = b.u, b.v
        base0 = old_lines[0].base
        if align is None:
            align = self._guess_align(b)

        # 4. lignes conservées / réécrites
        kept, result_lines = 0, []
        new_elements = []
        for k, (txt, sts, last) in enumerate(new_lines):
            old = old_lines[k] if k < len(old_lines) else None
            old_last = old is not None and (k == len(old_lines) - 1 or b.breaks[k] == "\n")
            same = not force and old is not None and old.text == txt and (align != "justify" or old_last == last) \
                and all(s == g for s, g in zip(sts, self._line_styles(old)))
            if same:
                result_lines.append(old)
                kept += 1
                continue
            if old is not None:
                Selection(self, old.runs + old.trail).delete()
            if not txt:
                continue
            x_start = b.x_first if k == 0 else b.x_cont
            exact = old is not None and old.text == txt and old_last == last   # même ligne, autre style
            el = self._new_line(b, txt, sts, old, x_start, base0 + k * lead, u, v, width, align, last, sc, exact)
            if el is not None:
                new_elements.append(el)
                result_lines.append(TextLine([el], old.marker if old is not None else None))
        for old in old_lines[len(new_lines):]:
            Selection(self, old.runs + old.trail).delete()
        if old_lines[0].marker and result_lines and result_lines[0].marker is None:
            result_lines[0].marker = old_lines[0].marker
        if not result_lines:
            if old_lines[0].marker:
                old_lines[0].marker.deleted = True
            b.lines = old_lines[:1]
        else:
            b.lines = result_lines
        shift = (len([t for t in new_lines if t[0]]) - len(old_lines)) * lead
        if flow and abs(shift) > 1e-6:
            moved = Selection(self, [e for e in self.below(_Frozen(old_lines, self), until=flow_until)
                                     if e not in new_elements])
            moved._transform_dev((1, 0, 0, 1, v[0] * shift, v[1] * shift))
        b._width = width
        return shift

    def _line_styles(self, ln: TextLine) -> list:
        out = []
        glyphs = list(ln.glyphs())
        gi, buf, cur = 0, "", None
        for ch in ln.text:
            if gi < len(glyphs) and not buf:
                buf, cur = glyphs[gi][0].text, glyphs[gi][0].style
                gi += 1
            if buf and buf[0] == ch:
                buf = buf[1:]
                out.append(cur)
            else:
                out.append(out[-1] if out else glyphs[0][0].style)
        return out

    def _learned_leading(self, st: TextStyle) -> float | None:
        cands = [b.leading for b in self.blocks if b.leading and b.style.xref == st.xref and abs(b.style.size - st.size) < 0.01]
        cands = cands or [b.leading for b in self.blocks if b.leading and abs(b.style.size - st.size) < 0.01]
        return sorted(cands)[len(cands) // 2] if cands else None

    def _guess_align(self, b: TextBlock) -> str:
        if len(b.lines) >= 3:
            ends = [ln.x1 for ln in b.lines[:-1]]
            if max(ends) - min(ends) < 0.6 and b.lines[-1].x1 < max(ends) - 2:
                return "justify"
        if len(b.lines) == 1:                     # une date alignée à droite partage son bord droit
            ln = b.lines[0]                       # avec d'autres lignes, mais pas son bord gauche
            others = [o for o in self.lines if o is not ln and dot(o.u, ln.u) > 0.999]
            same_end = sum(1 for o in others if abs(o.x1 - ln.x1) < 1.0)
            same_start = sum(1 for o in others if abs(o.x0 - ln.x0) < 1.0)
            if same_end and not same_start:
                return "right"
        return "left"

    def _new_line(self, b, txt, sts, old, x_start, base, u, v, width, align, last, sc, exact=False) -> Element | None:
        """Prépare une ligne de texte (écrite à l'enregistrement, après l'opérateur b.anchor)."""
        # Les paires de caractères inchangées gardent leur écart d'origine (crénage, espaces
        # implicites…) ; le reste avance de la largeur réelle du glyphe.
        items = old.items() if old is not None else []
        match = {}
        if items:
            sm = difflib.SequenceMatcher(None, "".join(c for c, *_ in items), txt, autojunk=False)
            for tag, i1, i2, j1, j2 in sm.get_opcodes():
                if tag == "equal":
                    for k in range(i2 - i1):
                        match[j1 + k] = i1 + k
        plans, pen, prev_j, x_prev, i_prev = [], 0.0, None, 0.0, None
        j, n = 0, len(txt)
        while j < n:
            ch, st = txt[j], sts[j]
            i = match.get(j)
            g = items[i][2] if i is not None else None
            span = len(g.text) if g is not None else 1
            actual = False
            if (g is not None and span > 1 and g.code is not None and st == g.style
                    and all(match.get(j + t) == i + t for t in range(1, span))):
                # Un glyphe pour plusieurs caractères (ligature « ﬁ » lue « fi ») : même glyphe.
                ch, target, code, w, hs, actual = g.text, ("src", st.xref), g.code, g.w_em, 1.0, g.actual
                adv = g.adv
            elif i is not None and items[i][4]:
                target, code, w, hs = ("virtual",), None, 0.25, 1.0   # espace implicite : un saut, pas un glyphe
                span, adv = 1, self._adv(" ", st) * sc
            else:
                span = 1
                target, code, w, hs = self._plan_char(ch, st)
                if target is None:
                    j += 1
                    continue
                adv = self._adv(ch, st) * sc
            # Ligne justifiée modifiée : les espaces sont recalculés (puis élargis uniformément).
            keep = (i is not None and prev_j is not None and match.get(prev_j) == i - 1
                    and not (align == "justify" and not exact and " " in (ch, txt[prev_j])))
            x = x_prev + (items[i][1] - items[i_prev][1]) if keep else pen
            # Repositionner là où l'original repositionnait : chaque lecteur arrondit alors
            # exactement comme sur l'original (MuPDF arrondit les largeurs, Acrobat non).
            anchor = not plans or (i is not None and items[i][3])
            plans.append(dict(ch=ch, st=st, target=target, code=code, w=w, hs=hs, x=x, anchor=anchor,
                              adv=adv, actual=actual))
            x_prev, prev_j, i_prev = x, j + span - 1, i
            pen = x + adv
            j += span
        if not plans:
            return None
        line_w = pen
        if align == "justify" and not last and not exact:
            spaces = [k for k, p in enumerate(plans) if p["ch"] == " "]
            slack = width - line_w
            if spaces and 0 < slack < 0.5 * width:
                add = slack / len(spaces)
                shift = 0.0
                for k, p in enumerate(plans):
                    p["x"] += shift
                    if p["ch"] == " ":
                        shift += add
                line_w = width
        dx = 0.0
        if align == "right" and old is not None:
            dx = old.x1 - x_start - line_w
        elif align == "right":
            dx = width - line_w
        elif align == "center":
            dx = (width - line_w) / 2
        origin = (u[0] * (x_start + dx) + v[0] * base, u[1] * (x_start + dx) + v[1] * base)
        ref = (old.runs[0] if old is not None and old.runs else b.lines[0].runs[0])
        ctm = self.state_after.get(b.anchor, ref.gs).ctm
        lin = mul(ref.tm, ref.gs.ctm)            # orientation et échelle de la ligne de référence
        dev = (lin[0], lin[1], lin[2], lin[3], origin[0], origin[1])
        tm_user = mul(dev, inv(ctm))
        glyphs = []
        fi_cache = {}
        for p in plans:
            st = p["st"]
            fi = fi_cache.setdefault(st.xref, self.editor.font_info(st.xref))
            o = (origin[0] + u[0] * p["x"], origin[1] + u[1] * p["x"])
            hz = st.size * st.Tz / 100 * p["hs"]
            trm = (lin[0] * hz, lin[1] * hz, lin[2] * st.size, lin[3] * st.size, o[0], o[1])
            box = rect_map(trm, (0, fi["desc"], p["w"], fi["asc"]))
            glyphs.append(Glyph(p["ch"], p["code"], o, p["adv"], box, st, p["w"], p["actual"]))
        self._new_count += 1
        el = Element(self, "text", [b.anchor], rect_or([g.box for g in glyphs]), ref.gs, glyphs=glyphs,
                     tm=tm_user, synthetic=dict(n=self._new_count, anchor=b.anchor, tm=tm_user, ctm=ctm,
                                                plans=plans, scale=sc))
        el.tm = ref.tm
        self.elements.append(el)
        return el

    # -- écriture -------------------------------------------------------------
    def _write(self, cache, tounicode):
        data = self._serialize(cache, tounicode)
        doc = self.doc
        xref = doc.get_new_xref()
        doc.update_object(xref, "<<>>")
        doc.update_stream(xref, data)
        doc.xref_set_key(self.page_xref, "Contents", f"{xref} 0 R")

    def _replace_images(self):
        for xref, image in self.image_replacements:
            tmp = self.doc.new_page(width=10, height=10)
            nx = tmp.insert_image(tmp.rect, stream=image) if isinstance(image, (bytes, bytearray)) \
                else tmp.insert_image(tmp.rect, filename=str(image))
            self.doc.xref_copy(nx, xref)
            self.doc.delete_page(tmp.number)
        self.image_replacements.clear()

    def _serialize(self, cache, tounicode) -> bytes:
        ops, s = self.ops, self.data
        pre, post, body = {}, {}, {}

        def add(d, i, text):
            d[i] = d.get(i, "") + text

        by_op = {}
        for e in self.elements:
            if e.synthetic is None:
                for i in e.ops:
                    by_op.setdefault(i, []).append(e)

        # Textes : un plan par bloc BT … ET
        bts = {}
        for e in self.elements:
            if e.kind == "text" and e.synthetic is None and e.bt is not None:
                bts.setdefault(e.bt, []).append(e)
        for bt, runs in bts.items():
            if not any(r.deleted or not is_identity(r.M) or r.color for r in runs):
                continue
            Ms = {r.M for r in runs if not r.deleted}
            et = self._et_of(bt)
            ctm = runs[0].gs.ctm
            simple = len(Ms) <= 1 and all(self._can_drop(r, et) for r in runs if r.deleted)
            if simple:
                M = next(iter(Ms)) if Ms else I6
                K = mul(mul(ctm, M), inv(ctm)) if not is_identity(M) else None
                if K is not None:
                    add(post, bt, f"\n{mat(K)} Tm")
                for op in ops[bt + 1:et]:
                    if K is not None and op.name == "Tm" and len(op.args) == 6:
                        body[op.index] = f"{mat(mul(tuple(float(x) for x in op.args), K))} Tm"
                for r in runs:
                    i = r.ops[0]
                    if r.deleted:
                        body[i] = self._dropped_show(ops[i], r, et)
                    elif r.color:
                        add(pre, i, f"{num(r.color[0])} {num(r.color[1])} {num(r.color[2])} rg\n")
                        add(post, i, "\n" + self._restore_fill(r.gs))
            else:                                  # normalisation : position absolue avant chaque affichage
                for op in ops[bt + 1:et]:
                    if op.name in ("Td", "T*", "Tm"):
                        body[op.index] = ""
                    elif op.name == "TD":
                        body[op.index] = f"{num(-float(op.args[1]))} TL"
                for r in runs:
                    i, op = r.ops[0], ops[r.ops[0]]
                    tw = f"{num(float(op.args[0]))} Tw {num(float(op.args[1]))} Tc " if op.name == '"' else ""
                    if r.deleted:
                        body[i] = tw
                        continue
                    K = mul(mul(r.gs.ctm, r.M), inv(r.gs.ctm))
                    show = s[op.start:op.end].decode("latin-1") if op.name in ("Tj", "TJ") \
                        else f"{_pdf_string(op.args[-1])} Tj"
                    col = (f"{num(r.color[0])} {num(r.color[1])} {num(r.color[2])} rg\n" if r.color else "")
                    body[i] = f"{col}{tw}{mat(mul(r.tm, K))} Tm {show}" + (("\n" + self._restore_fill(r.gs)) if r.color else "")

        # Tracés, images, formulaires, découpes
        for e in self.elements:
            if e.synthetic is not None or e.kind == "text":
                continue
            K = mul(mul(e.gs.ctm, e.M), inv(e.gs.ctm)) if not is_identity(e.M) else None
            if e.kind in ("path", "clip"):
                if K is not None:
                    for i in e.ops:
                        if ops[i].name in PATH_BUILD:
                            body[i] = self._map_path_op(ops[i], K)
                if e.deleted and e.kind == "path":
                    body[e.ops[-1]] = "n"
                elif e.color and e.kind == "path":
                    c = " ".join(num(x) for x in e.color)
                    setc = (f"{c} rg " if e.fill else "") + (f"{c} RG" if e.stroke else "")
                    add(pre, e.ops[0], setc + "\n")
                    add(post, e.ops[-1], "\n" + (self._restore_fill(e.gs) if e.fill else "")
                        + ("\n" + "\n".join(e.gs.stroke or ("0 G",)) if e.stroke else ""))
            else:
                i = e.ops[0]
                if e.deleted:
                    body[i] = ""
                elif K is not None:
                    add(pre, i, f"q {mat(K)} cm\n")
                    add(post, i, "\nQ")

        # Nouvelles lignes de texte
        for e in self.elements:
            if e.synthetic is not None and not e.deleted:
                add(post, e.synthetic["anchor"], "\n" + self._emit_line(e, cache, tounicode))

        out, prev = [], 0
        for op in ops:                             # séparateurs systématiques : certains producteurs
            out.append(s[prev:op.start])           # collent les opérateurs (« Tf<0041> Tj »)
            if pre.get(op.index):
                out.append(b"\n" + pre[op.index].strip("\n").encode("latin-1") + b"\n")
            if op.index in body:
                out.append(b" " + body[op.index].encode("latin-1") + b" ")
            else:
                out.append(s[op.start:op.end])
            if post.get(op.index):
                out.append(b"\n" + post[op.index].strip("\n").encode("latin-1") + b"\n")
            prev = op.end
        out.append(s[prev:])
        return b"".join(out)

    def _restore_fill(self, gs: GState) -> str:
        return "\n".join(gs.fill) if gs.fill else "0 g"

    def _can_drop(self, r: Element, et: int) -> bool:
        """Un affichage supprimé peut-il disparaître sans décaler le suivant du même BT ?"""
        if not self._dependent(r, et):
            return True
        return r.gs.size != 0 and r.gs.Tz != 0

    def _dependent(self, r: Element, et: int) -> bool:
        for op in self.ops[r.ops[0] + 1:et]:
            if op.name in ("Td", "TD", "Tm", "T*", "'", '"'):
                return False
            if op.name in ("Tj", "TJ"):
                return True
        return False

    def _dropped_show(self, op: Op, r: Element, et: int) -> str:
        pre = "T*" if op.name == "'" else \
            f"{num(float(op.args[0]))} Tw {num(float(op.args[1]))} Tc T*" if op.name == '"' else ""
        if self._dependent(r, et) and r.adv_text:
            n = -r.adv_text * 1000 / (r.gs.size * r.gs.Tz / 100)
            return (pre + " " if pre else "") + f"[{num(n)}] TJ"
        return pre

    @staticmethod
    def _map_path_op(op: Op, K) -> str:
        v = [float(x) for x in op.args]
        if op.name == "re":
            x, y, w, h = v
            if abs(K[1]) < 1e-12 and abs(K[2]) < 1e-12:
                x0, y0 = tpt(K, x, y)
                return f"{num(x0)} {num(y0)} {num(w * K[0])} {num(h * K[3])} re"
            pts = [tpt(K, *p) for p in ((x, y), (x + w, y), (x + w, y + h), (x, y + h))]
            return (f"{num(pts[0][0])} {num(pts[0][1])} m " + " ".join(f"{num(px)} {num(py)} l" for px, py in pts[1:]) + " h")
        pts = [tpt(K, x, y) for x, y in zip(v[0::2], v[1::2])]
        return " ".join(f"{num(px)} {num(py)}" for px, py in pts) + (" " if pts else "") + op.name

    def _emit_line(self, e: Element, cache, tounicode) -> str:
        syn = e.synthetic
        ctm = syn["ctm"]
        K = mul(mul(ctm, e.M), inv(ctm))
        tm = mul(syn["tm"], K)
        page = self.doc[self.pno]
        eng = self.editor.engine
        anchor_gs = self.state_after.get(syn["anchor"], e.gs)
        out = ["q", "BT"]
        cur_style, cur_font, cur_tz, tj, pen = None, None, None, [], 0.0
        sc = syn["scale"]

        def flush():
            if tj:
                out.append("[" + " ".join(tj) + "] TJ")
                tj.clear()

        for p in syn["plans"]:
            st, target = p["st"], p["target"]
            if target[0] == "virtual":
                continue
            if st != cur_style:
                flush()
                out.append("\n".join(st.fill) if st.fill else "0 g")
                if st.Tr in (1, 2, 5, 6) and st.stroke:
                    out.append("\n".join(st.stroke))
                    out.append(f"{num(st.lw)} w")
                if st.ca < 1 and abs(st.ca - anchor_gs.ca) > 1e-6:
                    out.append(f"/{page._set_opacity(CA=st.ca, ca=st.ca)} gs")
                out.append(f"{num(st.Tc)} Tc {num(st.Tw)} Tw {num(st.Tr)} Tr {num(st.Ts)} Ts")
                cur_style, cur_font, cur_tz = st, None, None
            if target[0] == "src":
                sf = self.editor.font_info(st.xref)["sf"]
                res, nbytes, widths, dw = st.font, sf.code_bytes, sf.widths, sf.default_width
                if sf.has_tounicode and p["code"] not in sf.tu_codes:
                    tounicode.setdefault(("add", st.xref), {})[p["code"]] = p["ch"]
            else:
                wf = eng._write_font(page, target, cache, tounicode)
                res, nbytes, widths, dw = wf[0], wf[1], wf[2], wf[3]
                if wf[5]:
                    tounicode[wf[4]][p["code"]] = p["ch"]
            tz = st.Tz * p["hs"]
            if (res, st.size) != cur_font or tz != cur_tz:
                flush()
                out.append(f"/{res} {num(st.size)} Tf {num(tz)} Tz")
                cur_font, cur_tz = (res, st.size), tz
            target_x = p["x"] / sc                 # unités d'espace texte
            if p["actual"]:
                flush()
                out.append(f"/Span<</ActualText <FEFF{p['ch'].encode('utf-16-be').hex().upper()}>>> BDC")
            if p["anchor"]:
                flush()
                out.append(f"{mat(mul((1, 0, 0, 1, target_x, 0), tm))} Tm")
                pen = target_x
            delta = target_x - pen
            if abs(delta) > 1e-6:
                tj.append(num(-delta * 1000 / (st.size * tz / 100)))
            tj.append(f"<{p['code']:0{nbytes * 2}X}>")
            if p["actual"]:
                flush()
                out.append("EMC")
            sp = st.Tw if (p["ch"] == " " and nbytes == 1 and target[0] == "src") else 0
            pen = target_x + (widths.get(p["code"], dw) * st.size + st.Tc + sp) * tz / 100
        flush()
        out += ["ET", "Q"]
        return "\n".join(out)

    # -- export pour une interface ---------------------------------------------
    def to_dict(self) -> dict:
        def rect(r):
            return [round(r.x0, 2), round(r.y0, 2), round(r.x1, 2), round(r.y1, 2)]
        blocks = []
        for k, b in enumerate(self.blocks):
            st = b.style
            fi = self.editor.font_info(st.xref)
            rgb = b.lines[0].runs[0].gs.fill_rgb
            blocks.append(dict(id=f"b{k}", text=b.text, bbox=rect(b.bbox), font=fi["sf"].name, size=round(st.size, 2),
                               color="#%02x%02x%02x" % tuple(int(round(c * 255)) for c in rgb) if rgb else None,
                               lines=len(b.lines), leading=round(b.leading, 2) if b.leading else None,
                               width=round(b.width, 2) if b.width < math.inf else None, align=self._guess_align(b),
                               marker=b.lines[0].marker.text if b.lines[0].marker else None))
        elements = [dict(id=e.id, kind=e.kind, bbox=rect(e.bbox), **({"text": e.text} if e.kind == "text" else {}))
                    for e in self.elements if e.kind != "clip"]
        return dict(page=self.pno, blocks=blocks, elements=elements)


class _Frozen:
    """Emprise figée d'un paragraphe (avant sa réécriture), pour sélectionner ce qui est dessous."""

    def __init__(self, lines, page):
        self.elements = Selection(page, [e for ln in lines for e in ln.elements])
        self.bbox = self.elements.bbox




# --------------------------------------------------------------------------- #
# Ligne de commande
# --------------------------------------------------------------------------- #
def run_script(ed: PdfEditor, script: list[dict]):
    """Applique une liste d'opérations JSON (pour une API web)."""
    for step in script:
        pg = ed[step.get("page", 0)]
        op = step["op"]
        if op == "set_text":
            pg.find(step["find"]).set_text(step["text"], width=step.get("width"), align=step.get("align"),
                                           flow=step.get("flow", False), flow_until=step.get("flow_until"))
        elif op == "set_line":
            pg.set_line(step["find"], step["text"], align=step.get("align"))
        elif op == "delete":
            pg.find(step["find"]).delete(flow=step.get("flow", False), flow_until=step.get("flow_until"))
        elif op in ("move", "scale", "color"):
            sel = pg.find(step["find"]).elements if "find" in step else Selection(pg, [pg.images[step["image"]]])
            if op == "move":
                sel.move(step.get("dx", 0), step.get("dy", 0))
            elif op == "scale":
                sel.scale(step["factor"])
            else:
                sel.set_color(step["rgb"])
        elif op == "replace_image":
            pg.images[step.get("image", 0)].replace(step["file"])
        else:
            raise ValueError(f"opération inconnue : {op}")


def main(argv=None):
    import argparse
    ap = argparse.ArgumentParser(description="Éléments d'une page PDF : lister, modifier")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("list", help="paragraphes et éléments (JSON)")
    p.add_argument("pdf")
    p.add_argument("--page", type=int, default=0)
    p = sub.add_parser("edit", help="appliquer un script JSON d'opérations")
    p.add_argument("pdf")
    p.add_argument("out")
    p.add_argument("script")
    a = ap.parse_args(argv)
    ed = PdfEditor(a.pdf)
    if a.cmd == "list":
        json.dump(ed[a.page].to_dict(), sys.stdout, ensure_ascii=False, indent=1)
        print()
    else:
        run_script(ed, json.loads(Path(a.script).read_text(encoding="utf-8")))
        ed.save(a.out)
        for w in ed.warnings:
            print("⚠", w, file=sys.stderr)


if __name__ == "__main__":
    main()
