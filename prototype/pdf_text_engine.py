# -*- coding: utf-8 -*-
"""
Milooze PDF : détection fine du texte et réécriture fidèle (prototype).

Principe
--------
1. DÉTECTION : on lit chaque glyphe réellement dessiné (``page.get_texttrace``) avec
   son Unicode, son identifiant de glyphe, sa police, sa taille, sa couleur (dans
   l'espace colorimétrique d'origine), son opacité, son mode de rendu et la position
   exacte de sa ligne de base. On reconstruit ensuite nous-mêmes les lignes et les
   paragraphes : ligatures décomposées, espaces « implicites » ajoutés, doublons
   (faux gras, ombres) regroupés, colonnes séparées.

2. RÉÉCRITURE : pas de rectangle blanc, pas de police « qui ressemble ».
   * On retire uniquement les glyphes de la ligne (rédaction « texte seul » :
     fonds, images et traits restent intacts).
   * On réécrit la ligne avec la police embarquée dans le PDF (même objet police
     quand c'est possible), aux positions d'origine : crénage, interlettrage et
     justification conservés pour tout ce qui n'a pas changé.
   * Si un caractère n'existe pas dans le sous-ensemble embarqué, on cherche la
     police complète sur le système (même police → rendu identique), puis un
     substitut métriquement compatible, puis une police générique.

Dépendances : ``pip install pymupdf fonttools``
"""
from __future__ import annotations

import dataclasses
import difflib
import io
import json
import logging
import os
import re
import statistics
import sys
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path

import pymupdf
from fontTools import subset as ft_subset
from fontTools.ttLib import TTCollection, TTFont

logging.getLogger("fontTools").setLevel(logging.ERROR)

# --------------------------------------------------------------------------- #
# Constantes
# --------------------------------------------------------------------------- #
LIGATURES = {"\ufb00": "ff", "\ufb01": "fi", "\ufb02": "fl", "\ufb03": "ffi",
             "\ufb04": "ffl", "\ufb05": "st", "\ufb06": "st"}
SUBSET_PREFIX = re.compile(r"^[A-Z]{6}\+")

# Substituts métriquement compatibles (mêmes largeurs de caractères).
SUBSTITUTES = {
    "arial": "liberationsans", "helvetica": "liberationsans", "arialnarrow": "liberationsansnarrow",
    "timesnewroman": "liberationserif", "times": "liberationserif", "timesroman": "liberationserif",
    "couriernew": "liberationmono", "courier": "liberationmono",
    "calibri": "carlito", "cambria": "caladea", "georgia": "gelasio",
    "segoeui": "dejavusans", "verdana": "dejavusans", "tahoma": "dejavusans",
}
GENERIC = {"serif": "liberationserif", "sans": "liberationsans", "mono": "liberationmono"}

# Drapeaux MuPDF des spans
FLAG_ITALIC, FLAG_SERIF, FLAG_MONO, FLAG_BOLD = 2, 4, 8, 16

DEFAULT_FONT_DIRS = [
    "/usr/share/fonts", "/usr/local/share/fonts", "~/.fonts", "~/.local/share/fonts",
    "C:/Windows/Fonts", "~/AppData/Local/Microsoft/Windows/Fonts",
    "/Library/Fonts", "/System/Library/Fonts", "~/Library/Fonts",
    str(Path(__file__).with_name("fonts")),  # polices fournies avec l'application
]


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", s.lower())


# --------------------------------------------------------------------------- #
# Structures de données
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class Style:
    font: int                 # xref de la police source (0 = inconnue)
    size: float
    colorspace: int           # 1 = gris, 3 = RVB, 4 = CMJN : conservé tel quel
    color: tuple
    opacity: float
    render_mode: int          # 0 remplissage, 1 contour, 2 les deux, 3 invisible (couche OCR)
    linewidth: float | None
    spacewidth: float
    seqno: int = field(compare=False, hash=False, default=0)


@dataclass
class Glyph:
    text: str                 # texte du glyphe (ligature décomposée : "fi")
    gid: int | None           # glyphe dans le programme de police (None = espace implicite)
    style: Style
    origin: tuple             # point de la ligne de base (repère MuPDF, y vers le bas)
    advance: float            # avance du glyphe le long de la ligne
    bbox: tuple
    dups: list = field(default_factory=list)   # dessins superposés : (d_along, d_perp, gid, Style)
    seq: int = -1             # rang du glyphe dans l'ordre de dessin de la page
    chained: bool = False     # positionné par l'avance du glyphe précédent (même chaîne Tj/TJ)
    raw_origin: tuple = None  # position telle que MuPDF la calcule (sert à l'effacement)
    code: int | None = None   # code du glyphe dans le flux d'origine (si la police est réutilisable)


@dataclass
class Line:
    id: str
    page: int
    dir: tuple
    glyphs: list
    block: int = -1

    @property
    def origin(self):
        return self.glyphs[0].origin

    @property
    def text(self) -> str:
        return "".join(g.text for g in self.glyphs)

    @property
    def bbox(self) -> pymupdf.Rect:
        r = pymupdf.Rect(self.glyphs[0].bbox)
        for g in self.glyphs[1:]:
            r |= pymupdf.Rect(g.bbox)
        return r

    def along(self, p) -> float:
        o, d = self.origin, self.dir
        return (p[0] - o[0]) * d[0] + (p[1] - o[1]) * d[1]

    def perp(self, p) -> float:
        o, d = self.origin, self.dir
        return (p[0] - o[0]) * -d[1] + (p[1] - o[1]) * d[0]

    @property
    def length(self) -> float:
        last = self.glyphs[-1]
        return self.along(last.origin) + last.advance

    @property
    def ink_bbox(self) -> pymupdf.Rect:
        """Emprise visible (sans les espaces de début/fin) : sert à deviner l'alignement."""
        ink = [g for g in self.glyphs if not g.text.isspace()] or self.glyphs
        r = pymupdf.Rect(ink[0].bbox)
        for g in ink[1:]:
            r |= pymupdf.Rect(g.bbox)
        return r


@dataclass
class SourceFont:
    xref: int
    name: str                 # nom PostScript sans le préfixe de sous-ensemble
    subtype: str
    ext: str
    buffer: bytes | None
    reusable: bool            # on peut écrire des codes directement dans l'objet police d'origine
    code_bytes: int = 2
    widths: dict = field(default_factory=dict)   # code -> largeur en unités de texte (1 = 1 em)
    default_width: float = 1.0
    observed: dict = field(default_factory=dict)  # texte -> gid vu dans le document
    observed_adv: dict = field(default_factory=dict)  # texte -> avance en em
    cmap: dict = field(default_factory=dict)      # unicode -> gid (glyphes réellement présents)
    flags: int = 0
    embeddable: bool = False   # programme de police extractible et ré-embarquable (TrueType/OpenType)
    gid_is_code: bool = False  # code écrit = identifiant de glyphe (CID Identity, Type3)
    code_of: dict = field(default_factory=dict)   # texte -> code (ToUnicode, Encoding, Differences)
    explicit: set = field(default_factory=set)    # textes déclarés dans ToUnicode / Differences
    has_tounicode: bool = False
    tu_codes: set = field(default_factory=set)
    base14: bool = False       # police standard non embarquée : tous ses glyphes existent chez le lecteur
    probed: bool = False       # largeurs présentes dans le PDF : structure des chaînes connue (cf. _bumped_copy)
    adv_em: dict = field(default_factory=dict)    # gid -> avance (em) lue dans le programme de police

    @property
    def ligatures(self) -> set:
        return {t for t in self.observed if len(t) > 1}

    def available_chars(self) -> str:
        """Caractères que cette police peut dessiner sans repli (pour prévenir l'utilisateur)."""
        chars = {t for t in self.observed if len(t) == 1} | {chr(u) for u in self.cmap}
        if self.reusable and not self.gid_is_code:
            chars |= {t for t in self.code_of if len(t) == 1 and (self.base14 or t in self.explicit)}
        return "".join(sorted(chars))

    def code_for(self, text: str, gid: int) -> int | None:
        """Code à écrire dans le flux pour redessiner ce glyphe avec l'objet police d'origine."""
        if not self.reusable:
            return None
        return gid if self.gid_is_code else self.code_of.get(text)

    def lookup(self, text: str):
        """('src', code) : écrire dans la police d'origine ; ('emb', gid) : ré-embarquer son
        programme ; None : glyphe absent de cette police."""
        if self.reusable:
            if self.gid_is_code:
                gid = self.observed.get(text)
                if gid is None and len(text) == 1:
                    gid = self.cmap.get(ord(text))
                if gid is not None:
                    return "src", gid
            else:
                code = self.code_of.get(text)
                present = (text in self.observed or text in self.explicit or self.base14
                           or (len(text) == 1 and ord(text) in self.cmap))
                if code is not None and present:
                    return "src", code
        if self.embeddable:
            gid = self.observed.get(text)
            if gid is None and len(text) == 1:
                gid = self.cmap.get(ord(text))
            if gid is not None:
                return "emb", gid
        return None

    def mupdf_width(self, code: int) -> float:
        """Largeur telle que MuPDF l'applique : arrondie au 1/1000 em (tronquée pour un Type3)."""
        w = self.widths.get(code, self.default_width) * 1000
        return (int(w) if self.code_bytes == 1 else round(w)) / 1000


@dataclass
class FallbackFont:
    path: str
    index: int
    quality: str              # same-font | substitute | approximate
    cmap: dict
    upem: int
    hmtx: dict                # gid -> avance (unités de police)
    hscale: float = 1.0       # compression/étirement horizontal pour retrouver les largeurs d'origine
    needed: set = field(default_factory=set)
    buffer: bytes | None = None


@dataclass
class Placed:
    text: str
    gid: int | None
    target: tuple             # ("src", xref) | ("fb", xref_source) | ("virtual",)
    style: Style
    origin: tuple
    dir: tuple
    advance: float
    hscale: float = 1.0
    anchor_here: bool = True  # nouveau positionnement absolu (Tm) avant ce glyphe


# --------------------------------------------------------------------------- #
# Utilitaires PDF
# --------------------------------------------------------------------------- #
def _parse_numbers_array(text: str) -> list:
    """Parse un tableau PDF (ex. /W) en liste imbriquée de nombres."""
    tokens = re.findall(r"\[|\]|[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?", text)
    stack, cur = [], []
    for t in tokens:
        if t == "[":
            stack.append(cur)
            cur = []
        elif t == "]":
            done, cur = cur, stack.pop()
            cur.append(done)
        else:
            cur.append(float(t))
    return cur[0] if len(cur) == 1 and isinstance(cur[0], list) else cur


def _resolve(doc, xref, key):
    """Valeur d'une clé, en suivant une éventuelle référence indirecte."""
    kind, val = doc.xref_get_key(xref, key)
    if kind == "xref":
        return doc.xref_object(int(val.split()[0]), compressed=True)
    return val if kind != "null" else None


def _parse_cid_widths(doc, cid_xref) -> tuple[dict, float]:
    widths = {}
    dw = _resolve(doc, cid_xref, "DW")
    default = float(dw) / 1000 if dw else 1.0
    w = _resolve(doc, cid_xref, "W")
    if not w:
        return widths, default
    arr, i = _parse_numbers_array(w), 0
    while i < len(arr):
        first = int(arr[i])
        if isinstance(arr[i + 1], list):
            for k, v in enumerate(arr[i + 1]):
                widths[first + k] = v / 1000
            i += 2
        else:
            for c in range(first, int(arr[i + 1]) + 1):
                widths[c] = arr[i + 2] / 1000
            i += 3
    return widths, default


def _descendant(doc, xref) -> int | None:
    kind, val = doc.xref_get_key(xref, "DescendantFonts")
    if kind == "array":
        return int(val.strip("[] ").split()[0])
    if kind == "xref":
        arr = doc.xref_object(int(val.split()[0]))
        return int(arr.strip("[] ").split()[0])
    return None


def _is_embedded(doc, xref) -> bool:
    """La police contient-elle son programme (FontFile/FontFile2/FontFile3) ?"""
    target = _descendant(doc, xref) or xref
    return any(doc.xref_get_key(target, f"FontDescriptor/{k}")[0] == "xref"
               for k in ("FontFile", "FontFile2", "FontFile3"))


def _glyph_has_outline(tt: TTFont, gname: str, char: str) -> bool:
    if char.isspace():
        return True
    if "glyf" in tt:
        return tt["glyf"][gname].numberOfContours != 0
    if "CFF " in tt:
        cs = tt["CFF "].cff.topDictIndex[0].CharStrings[gname]
        cs.decompile()
        return any(isinstance(t, str) and t not in ("endchar", "hsbw", "sbw") for t in cs.program)
    return True


def _tounicode_cmap(mapping: dict, code_bytes: int = 2) -> bytes:
    hexw = code_bytes * 2
    lines = ["/CIDInit /ProcSet findresource begin", "12 dict begin", "begincmap",
             "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
             "/CMapName /Milooze-UCS def", "/CMapType 2 def",
             "1 begincodespacerange", f"<{'0' * hexw}> <{'F' * hexw}>", "endcodespacerange"]
    items = sorted(mapping.items())
    for k in range(0, len(items), 100):
        chunk = items[k:k + 100]
        lines.append(f"{len(chunk)} beginbfchar")
        for code, text in chunk:
            lines.append(f"<{code:0{hexw}X}> <{text.encode('utf-16-be').hex().upper()}>")
        lines.append("endbfchar")
    lines += ["endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end"]
    return "\n".join(lines).encode()


def _utf16(hexstr: str) -> str:
    return bytes.fromhex(hexstr if len(hexstr) % 2 == 0 else "0" + hexstr).decode("utf-16-be", errors="replace")


def _parse_tounicode(data: str) -> dict:
    """CMap ToUnicode -> {code: texte}."""
    out = {}
    for block in re.findall(r"beginbfchar(.*?)endbfchar", data, re.S):
        for src, dst in re.findall(r"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>", block):
            out[int(src, 16)] = _utf16(dst)
    for block in re.findall(r"beginbfrange(.*?)endbfrange", data, re.S):
        for lo, hi, dst in re.findall(r"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(\[[^\]]*\]|<[0-9A-Fa-f]+>)", block):
            lo, hi = int(lo, 16), int(hi, 16)
            if dst.startswith("["):
                for i, d in enumerate(re.findall(r"<([0-9A-Fa-f]*)>", dst)):
                    out[lo + i] = _utf16(d)
            else:
                h = dst[1:-1]
                for i in range(min(hi - lo + 1, 65536)):
                    out[lo + i] = _utf16(f"{int(h, 16) + i:0{len(h)}X}")
    return out


BASE14 = {"Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique", "Helvetica", "Helvetica-Bold",
          "Helvetica-Oblique", "Helvetica-BoldOblique", "Times-Roman", "Times-Bold", "Times-Italic",
          "Times-BoldItalic", "Symbol", "ZapfDingbats", "Arial", "Arial,Bold", "Arial,Italic", "Arial,BoldItalic",
          "TimesNewRoman", "TimesNewRoman,Bold", "TimesNewRoman,Italic", "CourierNew"}


def _simple_encoding(doc, xref, subtype: str) -> tuple[dict, set]:
    """Encodage d'une police simple -> ({code: texte}, codes déclarés dans /Differences)."""
    from fontTools.agl import toUnicode
    kind, val = doc.xref_get_key(xref, "Encoding")
    base, diffs = None, None
    if kind == "name":
        base = val
    elif kind in ("dict", "xref"):
        target = int(val.split()[0]) if kind == "xref" else xref
        prefix = "" if kind == "xref" else "Encoding/"
        b = doc.xref_get_key(target, prefix + "BaseEncoding")
        base = b[1] if b[0] == "name" else None
        d = doc.xref_get_key(target, prefix + "Differences")
        diffs = d[1] if d[0] == "array" else (doc.xref_object(int(d[1].split()[0])) if d[0] == "xref" else None)
    codec = {"/MacRomanEncoding": "mac_roman", "/WinAnsiEncoding": "cp1252"}.get(base, "cp1252" if subtype == "TrueType" or base else "latin-1")
    table = {}
    for c in range(32, 256):
        try:
            table[c] = bytes([c]).decode(codec)
        except UnicodeDecodeError:
            pass
    declared = set()
    if diffs:
        code = 0
        for tok in re.findall(r"/[^\s/\[\]]+|\d+", diffs):
            if tok[0] != "/":
                code = int(tok)
                continue
            u = toUnicode(re.sub(r"#([0-9A-Fa-f]{2})", lambda m: chr(int(m.group(1), 16)), tok[1:]))
            if u:
                table[code] = u
                declared.add(code)
            code += 1
    return table, declared


# --------------------------------------------------------------------------- #
# Index des polices installées (portable : Windows, macOS, Linux)
# --------------------------------------------------------------------------- #
class SystemFonts:
    def __init__(self, dirs=None):
        self.entries = []
        for d in dirs or DEFAULT_FONT_DIRS:
            d = Path(os.path.expanduser(d))
            if not d.is_dir():
                continue
            for p in d.rglob("*"):
                if p.suffix.lower() in (".ttf", ".otf", ".ttc", ".otc"):
                    self._add(p)

    def _add(self, path: Path):
        try:
            fonts = TTCollection(str(path), lazy=True).fonts if path.suffix.lower() in (".ttc", ".otc") \
                else [TTFont(str(path), lazy=True)]
        except Exception:
            return
        for idx, f in enumerate(fonts):
            try:
                name = f["name"]
                fam = name.getDebugName(16) or name.getDebugName(1) or ""
                sub = name.getDebugName(17) or name.getDebugName(2) or ""
                ps = name.getDebugName(6) or ""
                os2 = f["OS/2"] if "OS/2" in f else None
                bold = (os2.usWeightClass >= 600) if os2 else "bold" in sub.lower()
                italic = bool(os2.fsSelection & 1) if os2 else "italic" in sub.lower()
                self.entries.append(dict(path=str(path), index=idx, family=_norm(fam),
                                         ps=_norm(ps), bold=bold, italic=italic))
            except Exception:
                continue

    def find(self, ps_name: str, flags: int):
        """Retourne (chemin, index, qualité) de la meilleure police disponible."""
        base = SUBSET_PREFIX.sub("", ps_name or "")
        parts = re.split(r"[-,]", base, maxsplit=1)
        fam = re.sub(r"(PSMT|PS|MT)$", "", parts[0])
        style = parts[1].lower() if len(parts) > 1 else ""
        bold = any(k in style for k in ("bold", "black", "heavy", "semibold", "demi")) or bool(flags & FLAG_BOLD)
        italic = any(k in style for k in ("italic", "oblique")) or bool(flags & FLAG_ITALIC)

        if base:
            for e in self.entries:                       # 1. même nom PostScript
                if e["ps"] == _norm(base):
                    return e["path"], e["index"], "same-font"
        candidates = []
        if fam:
            candidates.append((_norm(fam), "same-font"))  # 2. même famille
            if _norm(fam) in SUBSTITUTES:                 # 3. substitut métriquement compatible
                candidates.append((SUBSTITUTES[_norm(fam)], "substitute"))
        generic = "mono" if flags & FLAG_MONO else "serif" if flags & FLAG_SERIF else "sans"
        candidates.append((GENERIC[generic], "approximate"))  # 4. générique
        for fam_n, quality in candidates:
            same = [e for e in self.entries if e["family"] == fam_n]
            if not same:
                continue
            same.sort(key=lambda e: (e["bold"] != bold) * 2 + (e["italic"] != italic))
            return same[0]["path"], same[0]["index"], quality
        return None


# --------------------------------------------------------------------------- #
# Moteur
# --------------------------------------------------------------------------- #
class PdfTextEngine:
    def __init__(self, source, font_dirs=None, detect: bool = True):
        self.doc = source if isinstance(source, pymupdf.Document) else pymupdf.open(source)
        self.font_dirs = font_dirs
        self.fonts: dict[int, SourceFont] = {}
        self.fallbacks: dict[int, FallbackFont | None] = {}
        self.lines: list[Line] = []
        self.blocks: list[list[Line]] = []
        self.kern: dict = {}          # (police, a, b) -> crénage résiduel en em
        self.warnings: list[str] = []
        self._edits: list[tuple[Line, str, str]] = []
        if detect:          # detect=False : seulement l'analyse des polices (cf. pdf_elements.py)
            self._detect()

    # ------------------------------------------------------------------ polices
    _font_index_cache: dict = {}

    @property
    def system_fonts(self) -> SystemFonts:
        key = tuple(self.font_dirs or DEFAULT_FONT_DIRS)
        if key not in PdfTextEngine._font_index_cache:   # l'index est construit une seule fois
            PdfTextEngine._font_index_cache[key] = SystemFonts(self.font_dirs)
        return PdfTextEngine._font_index_cache[key]

    def _analyze_font(self, xref: int, basefont: str) -> SourceFont:
        doc = self.doc
        subtype = (doc.xref_get_key(xref, "Subtype")[1] or "").lstrip("/")
        name = SUBSET_PREFIX.sub("", basefont or "")
        try:
            _, ext, _, buf = doc.extract_font(xref)
        except Exception:
            ext, buf = "n/a", b""
        sf = SourceFont(xref=xref, name=name, subtype=subtype, ext=ext, buffer=buf or None, reusable=False)

        # Table code -> texte de la police (ToUnicode prioritaire)
        tu_kind, tu_val = doc.xref_get_key(xref, "ToUnicode")
        tounicode = {}
        if tu_kind == "xref":
            try:
                tounicode = _parse_tounicode(doc.xref_stream(int(tu_val.split()[0])).decode("latin-1"))
            except Exception:
                tounicode = {}
        sf.has_tounicode = bool(tounicode)
        sf.tu_codes = set(tounicode)

        def index_codes(code_to_text: dict, declared: set):
            for code, text in sorted(code_to_text.items(), reverse=True):   # plus petit code gagnant
                for t in {text, "".join(LIGATURES.get(c, c) for c in text)}:
                    sf.code_of[t] = code
                    if code in declared:
                        sf.explicit.add(t)

        if subtype == "Type0":
            enc = doc.xref_get_key(xref, "Encoding")[1]
            cid = _descendant(doc, xref)
            if cid and enc in ("/Identity-H", "/Identity-V"):
                sf.code_bytes = 2
                sf.widths, sf.default_width = _parse_cid_widths(doc, cid)
                sf.probed = True
                cid_sub = doc.xref_get_key(cid, "Subtype")[1]
                c2g = doc.xref_get_key(cid, "CIDToGIDMap")
                if cid_sub == "/CIDFontType2" and (c2g[0] == "null" or c2g[1] == "/Identity"):
                    sf.reusable = sf.gid_is_code = True        # code = CID = GID
                elif tounicode:                                # CFF/CID : code = CID, via ToUnicode
                    sf.reusable = True
                    index_codes(tounicode, set(tounicode))
        elif subtype == "Type3":
            fm = _parse_numbers_array(_resolve(doc, xref, "FontMatrix") or "[0.001 0 0 0.001 0 0]")
            first = int(float(_resolve(doc, xref, "FirstChar") or 0))
            ws = _parse_numbers_array(_resolve(doc, xref, "Widths") or "[]")
            sf.reusable, sf.gid_is_code, sf.code_bytes = True, True, 1   # code = « gid » pour un Type3
            sf.widths = {first + i: w * fm[0] for i, w in enumerate(ws)}
            sf.probed = bool(ws)
            sf.default_width = 0.0
        elif subtype in ("Type1", "MMType1", "TrueType"):
            sf.code_bytes = 1
            table, declared = _simple_encoding(doc, xref, subtype)
            table.update(tounicode)
            index_codes(table, declared | set(tounicode))
            sf.base14 = not buf and SUBSET_PREFIX.sub("", basefont or "") in BASE14
            ws = _resolve(doc, xref, "Widths")
            if ws:
                first = int(float(_resolve(doc, xref, "FirstChar") or 0))
                sf.widths = {first + i: w / 1000 for i, w in enumerate(_parse_numbers_array(ws))}
                sf.probed = True
                mw = _resolve(doc, xref, "FontDescriptor/MissingWidth")
                sf.default_width = float(mw) / 1000 if mw else 0.0
            elif sf.base14:                                    # métriques intégrées au lecteur
                try:
                    f14 = pymupdf.Font(fontname=sf.name)
                    sf.widths = {c: f14.glyph_advance(ord(t)) for c, t in table.items() if len(t) == 1}
                except Exception:
                    pass
            sf.reusable = bool(sf.code_of) and (bool(buf) or sf.base14)

        if buf and ext in ("ttf", "otf"):
            try:
                tt = TTFont(io.BytesIO(buf))
                order = tt.getGlyphOrder()
                best = tt["cmap"].getBestCmap() if "cmap" in tt else None
                for uni, gname in (best or {}).items():
                    if _glyph_has_outline(tt, gname, chr(uni)):
                        sf.cmap[uni] = order.index(gname) if gname in order else tt.getGlyphID(gname)
                upem = tt["head"].unitsPerEm
                sf.adv_em = {tt.getGlyphID(g): m[0] / upem for g, m in tt["hmtx"].metrics.items()}
                sf.embeddable = True
            except Exception:
                pass
        return sf

    def font(self, xref: int) -> SourceFont:
        """Analyse (une seule fois) l'objet police `xref`, sans passer par la détection."""
        if xref not in self.fonts:
            basefont = (self.doc.xref_get_key(xref, "BaseFont")[1] or "").lstrip("/")
            basefont = re.sub(r"#([0-9A-Fa-f]{2})", lambda m: chr(int(m.group(1), 16)), basefont)
            sf = self._analyze_font(xref, basefont)
            desc = _descendant(self.doc, xref) or xref
            pdf_flags = int(float(_resolve(self.doc, desc, "FontDescriptor/Flags") or 0))
            sf.flags = ((FLAG_MONO if pdf_flags & 1 else 0) | (FLAG_SERIF if pdf_flags & 2 else 0)
                        | (FLAG_ITALIC if pdf_flags & 64 else 0) | (FLAG_BOLD if pdf_flags & 262144 else 0)
                        | (FLAG_BOLD if re.search("bold|black|heavy", basefont, re.I) else 0))
            self.fonts[xref] = sf
        return self.fonts[xref]

    def _font_for_span(self, span, font_names: dict) -> int:
        """xref exacte de la police d'un span (cf. _traced_copy)."""
        m = re.match(r"(?:Type3 \((\d+) 0 R\)|MLZX(\d+)-)", span["font"])
        if m:
            xref = int(m.group(1) or m.group(2))
        else:                       # police non embarquée : son nom suffit (le lecteur choisit par nom)
            xref = next((x for x, n in font_names.items() if n and _norm(SUBSET_PREFIX.sub("", n)) == _norm(span["font"])), 0)
            if not xref:
                return 0
        if xref not in self.fonts:
            self.fonts[xref] = self._analyze_font(xref, font_names.get(xref, ""))
            self.fonts[xref].flags = span["flags"]
        return xref

    def _traced_copy(self):
        """Copie en mémoire où chaque police porte son xref dans son nom.

        MuPDF ne renvoie que le *nom* de la police d'un span ; or un PDF contient souvent
        plusieurs polices homonymes (sous-ensembles multiples d'« Arial » après une fusion,
        police d'origine + police ré-embarquée après une modification...). Le renommage
        temporaire rend l'association span -> objet police exacte.
        """
        tmp = pymupdf.open("pdf", self.doc.tobytes())   # mêmes numéros d'objets
        names = {}
        for page in tmp:
            for f in page.get_fonts(full=True):
                xref = f[0]
                if xref in names:
                    continue
                kind, val = tmp.xref_get_key(xref, "BaseFont")
                name = re.sub(r"#([0-9A-Fa-f]{2})", lambda m: chr(int(m.group(1), 16)), val.lstrip("/"))
                names[xref] = name if kind == "name" else ""
                # Seules les polices embarquées sont renommées : pour les autres, le lecteur
                # choisit la police d'après son nom, le changer modifierait le rendu.
                if kind == "name" and _is_embedded(tmp, xref):
                    tag = f"/MLZX{xref}-" + re.sub(r"[^A-Za-z0-9_.+-]", "", name)
                    tmp.xref_set_key(xref, "BaseFont", tag)
                    cid = _descendant(tmp, xref)
                    if cid:
                        tmp.xref_set_key(cid, "BaseFont", tag)
        return tmp, names

    @staticmethod
    def _bumped_copy(traced, font_xrefs):
        """Copie où toutes les largeurs de glyphes sont augmentées de 1/1000 em.

        Le décalage de chaque glyphe vaut alors (nombre de glyphes qui le précèdent dans la
        même chaîne Tj/TJ) / 1000 em. On retrouve ainsi la structure exacte du flux d'origine,
        ce qui permet (1) de corriger l'arrondi des largeurs fait par MuPDF et d'obtenir les
        positions exactes au sens de la norme (celles d'Acrobat, Chrome, pdf.js) et (2) de
        réécrire les glyphes inchangés avec la même structure, donc le même rendu partout.
        """
        tmp = pymupdf.open("pdf", traced.tobytes())
        for xref in font_xrefs:
            subtype = tmp.xref_get_key(xref, "Subtype")[1]
            if subtype == "/Type0":
                cid = _descendant(tmp, xref)
                if not cid:
                    continue
                widths, dw = _parse_cid_widths(tmp, cid)
                tmp.xref_set_key(cid, "W", "[" + " ".join(f"{c} [{w * 1000 + 1:.6f}]" for c, w in sorted(widths.items())) + "]")
                tmp.xref_set_key(cid, "DW", f"{dw * 1000 + 1:.6f}")
            else:
                ws = _resolve(tmp, xref, "Widths")
                if not ws:
                    continue
                inc = 1.0
                if subtype == "/Type3":
                    fm = _parse_numbers_array(_resolve(tmp, xref, "FontMatrix") or "[0.001 0 0 0.001 0 0]")
                    inc = 0.001 / fm[0]
                tmp.xref_set_key(xref, "Widths", "[" + " ".join(f"{w + inc:.6f}" for w in _parse_numbers_array(ws)) + "]")
        return tmp

    # ---------------------------------------------------------------- détection
    def _detect(self):
        traced, font_names = self._traced_copy()
        bumped = self._bumped_copy(traced, font_names)
        for pno, page in enumerate(traced):
            glyphs_by_dir = defaultdict(list)
            spans = page.get_texttrace()
            shifted = [c[2] for s in bumped[pno].get_texttrace() for c in s["chars"] if c[1] >= 0]
            if len(shifted) != sum(1 for s in spans for c in s["chars"] if c[1] >= 0):
                shifted = None                                # structure illisible : pas de correction
            seq = []                                          # (glyphe, largeur exacte, largeur MuPDF)
            for span in spans:
                fx = self._font_for_span(span, font_names)
                st = Style(fx, span["size"], span["colorspace"], tuple(span["color"]), span["opacity"],
                           span["type"], span.get("linewidth"), span.get("spacewidth") or span["size"] * 0.25,
                           span["seqno"])
                dx, dy = span["dir"]
                dkey = (round(dx, 3), round(dy, 3))
                clusters = []                         # un glyphe peut porter plusieurs caractères
                for uc, gid, origin, bbox in span["chars"]:
                    ch = chr(uc) if uc >= 0 else "\ufffd"
                    if gid < 0:
                        if clusters:
                            clusters[-1][0] += ch
                        continue
                    clusters.append([ch, gid, origin, bbox])
                sf = self.fonts.get(fx)
                for raw, gid, origin, bbox in clusters:
                    code = sf.code_for(raw, gid) if sf else None
                    wf = wm = None
                    if sf and sf.widths and code is not None:   # avance réelle = largeur du PDF
                        wf, wm = sf.widths.get(code, sf.default_width), sf.mupdf_width(code)
                        adv = wf * st.size
                    elif abs(dy) < 1e-3:              # sinon : largeur de la boîte du glyphe
                        adv = bbox[2] - bbox[0]
                    elif abs(dx) < 1e-3:
                        adv = bbox[3] - bbox[1]
                    else:
                        adv = st.size * 0.5
                    k, n, pos = len(seq), 0, tuple(origin)
                    if shifted is not None:           # glyphes précédents dans la même chaîne
                        b = shifted[k]
                        n = max(0, min(k, round(((b[0] - origin[0]) * dx + (b[1] - origin[1]) * dy) * 1000 / st.size)))
                        corr = sum((w1 - w2) * st.size for _, w1, w2 in seq[k - n:k] if w1 is not None)
                        pos = (origin[0] + dx * corr, origin[1] + dy * corr)
                    g = Glyph("".join(LIGATURES.get(c, c) for c in raw), gid, st, pos, adv, tuple(bbox),
                              seq=k, chained=n > 0, raw_origin=tuple(origin), code=code)
                    seq.append((g, wf, wm))
                    glyphs_by_dir[dkey].append(g)
            for dkey, glyphs in glyphs_by_dir.items():
                self._build_lines(pno, dkey, glyphs)
        self._build_blocks()
        self._learn_from_lines()

    def _build_lines(self, pno, d, glyphs):
        n = (-d[1], d[0])
        perp = lambda g: g.origin[0] * n[0] + g.origin[1] * n[1]
        along = lambda g: g.origin[0] * d[0] + g.origin[1] * d[1]
        glyphs.sort(key=perp)
        rows, cur = [], []
        for g in glyphs:                                       # 1. regrouper par ligne de base
            if cur and abs(perp(g) - statistics.median(perp(x) for x in cur[:50])) > 0.4 * max(
                    g.style.size, max(x.style.size for x in cur)):
                rows.append(cur)
                cur = []
            cur.append(g)
        if cur:
            rows.append(cur)
        for row in rows:
            row.sort(key=lambda g: (along(g), g.style.seqno))
            segs, seg = [], []
            for g in row:
                if seg:
                    last = seg[-1]
                    # 2. doublons superposés (faux gras, ombre) -> rattachés au glyphe principal
                    if g.text == last.text and abs(along(g) - along(last)) < 0.15 * g.style.size \
                            and abs(perp(g) - perp(last)) < 0.15 * g.style.size:
                        last.dups.append((along(g) - along(last), perp(g) - perp(last), g.gid, g.style))
                        continue
                    gap = along(g) - (along(last) + last.advance)
                    # 3. grand écart -> nouvelle colonne / nouveau segment
                    if gap > max(3 * last.style.spacewidth, 0.9 * last.style.size):
                        segs.append(seg)
                        seg = []
                    # 4. espace absent du flux mais visible -> espace implicite
                    elif gap > 0.5 * last.style.spacewidth and last.text != " " and g.text != " ":
                        o = (last.origin[0] + d[0] * last.advance, last.origin[1] + d[1] * last.advance)
                        seg.append(Glyph(" ", None, last.style, o, gap, (o[0], last.bbox[1], o[0] + gap * d[0] + 1e-3, last.bbox[3])))
                seg.append(g)
            if seg:
                segs.append(seg)
            for s in segs:
                while s and s[-1].text == " " and s[-1].gid is None:
                    s.pop()
                if s and s[0].text.strip() == "" and len(s) == 1:
                    continue
                if s:
                    self.lines.append(Line(f"p{pno}-l{len(self.lines)}", pno, d, s))

    def _build_blocks(self):
        by_page = defaultdict(list)
        for ln in self.lines:
            by_page[(ln.page, ln.dir)].append(ln)
        for lines in by_page.values():
            d = lines[0].dir
            lines.sort(key=lambda l: (l.origin[0] * -d[1] + l.origin[1] * d[0], l.bbox.x0))  # ordre de lecture
            used = set()
            for i, ln in enumerate(lines):
                if i in used:
                    continue
                block, last = [ln], ln
                for j in range(i + 1, len(lines)):
                    if j in used:
                        continue
                    o = lines[j]
                    size_l, size_o = last.glyphs[0].style.size, o.glyphs[0].style.size
                    gap = abs(last.perp(o.origin))
                    overlap = min(last.bbox.x1, o.bbox.x1) - max(last.bbox.x0, o.bbox.x0)
                    if gap <= 1.8 * size_l and overlap > 0 and 0.75 < size_o / size_l < 1.33:
                        block.append(o)
                        used.add(j)
                        last = o
                    elif gap > 1.8 * size_l:
                        break
                bid = len(self.blocks)
                for b in block:
                    b.block = bid
                self.blocks.append(block)

    def _learn_from_lines(self):
        """Apprend sur le document : glyphes disponibles, avances, crénage par paire."""
        residuals = defaultdict(list)
        for ln in self.lines:
            gs = ln.glyphs
            extras = [ln.along(gs[i + 1].origin) - ln.along(gs[i].origin) - gs[i].advance for i in range(len(gs) - 1)]
            track = self._tracking(gs, extras)
            for i, g in enumerate(gs):
                sf = self.fonts.get(g.style.font)
                if sf and g.gid is not None:
                    sf.observed.setdefault(g.text, g.gid)
                    sf.observed_adv.setdefault(g.text, g.advance / g.style.size)
                if i < len(extras) and g.style.font == gs[i + 1].style.font and " " not in (g.text, gs[i + 1].text):
                    residuals[(g.style.font, g.text, gs[i + 1].text)].append((extras[i] - track) / g.style.size)
        self.kern = {k: statistics.median(v) for k, v in residuals.items()}

    @staticmethod
    def _tracking(gs, extras) -> float:
        vals = [e for i, e in enumerate(extras) if gs[i].text != " " and gs[i + 1].text != " "]
        return statistics.median(vals) if vals else 0.0

    # ------------------------------------------------------------- export JSON
    def to_dict(self) -> dict:
        def hexcolor(st: Style):
            c = st.color
            if st.colorspace == 1:
                c = (c[0],) * 3
            elif st.colorspace == 4:
                c = tuple((1 - c[i]) * (1 - c[3]) for i in range(3))
            return "#" + "".join(f"{round(v * 255):02x}" for v in c[:3])

        out = {"pages": []}
        for pno, page in enumerate(self.doc):
            plines = []
            for ln in (l for l in self.lines if l.page == pno):
                main = max(ln.glyphs, key=lambda g: len(g.text) * (g.gid is not None))
                st, sf = main.style, self.fonts.get(main.style.font)
                plines.append({
                    "id": ln.id, "block": ln.block, "text": ln.text,
                    "bbox": [round(v, 2) for v in ln.bbox], "baseline_origin": [round(v, 2) for v in ln.origin],
                    "dir": ln.dir, "font": sf.name if sf else "?", "font_type": sf.subtype if sf else "?",
                    "size": round(st.size, 2), "color": hexcolor(st), "colorspace": {1: "gray", 3: "rgb", 4: "cmyk"}.get(st.colorspace, st.colorspace),
                    "bold": bool(sf and ("bold" in sf.name.lower())), "italic": bool(sf and re.search("italic|oblique", sf.name.lower())),
                    "opacity": st.opacity, "anchor_guess": self._guess_anchor(ln),
                    "flags": {
                        "invisible_text": st.render_mode == 3,
                        "unreliable_unicode": any(c == "\ufffd" or 0xE000 <= ord(c) <= 0xF8FF for c in ln.text),
                        "type3_font": bool(sf and sf.subtype == "Type3"),
                        "has_overprint_duplicates": any(g.dups for g in ln.glyphs),
                    },
                })
            out["pages"].append({"number": pno, "width": page.rect.width, "height": page.rect.height, "lines": plines})
        out["fonts"] = {x: {"name": f.name, "type": f.subtype, "embedded": f.ext, "reusable_in_place": f.reusable,
                            "known_chars": f.available_chars()}
                        for x, f in self.fonts.items()}
        return out

    def find_line(self, needle: str, page: int | None = None) -> Line:
        for ln in self.lines:
            if (page is None or ln.page == page) and needle in ln.text:
                return ln
        raise KeyError(f"Aucune ligne ne contient {needle!r}")

    # ----------------------------------------------------------------- édition
    def replace(self, line: Line | str, new_text: str, anchor: str = "auto"):
        """Programme le remplacement du texte d'une ligne (appliqué à save())."""
        if isinstance(line, str):
            line = next(l for l in self.lines if l.id == line)
        # une ligne ne peut avoir qu'une modification en attente : la dernière l'emporte
        self._edits = [e for e in self._edits if e[0] is not line] + [(line, new_text, anchor)]

    def _guess_anchor(self, ln: Line) -> str:
        tol = max(1.0, 0.1 * ln.glyphs[0].style.size)
        block = self.blocks[ln.block] if ln.block >= 0 else [ln]
        if len(block) >= 2:
            lefts = [b.ink_bbox.x0 for b in block]
            rights = [b.ink_bbox.x1 for b in block]
            left_ok = max(lefts) - min(lefts) < tol
            right_ok = max(rights[:-1]) - min(rights[:-1]) < tol if len(block) > 2 else abs(rights[0] - rights[1]) < tol
            if left_ok and right_ok and ln is not block[-1] and len(block) > 2:
                return "justify"
            if left_ok:
                return "left"
            if right_ok:
                return "right"
            centers = [(b.ink_bbox.x0 + b.ink_bbox.x1) / 2 for b in block]
            if max(centers) - min(centers) < tol:
                return "center"
        others = [o for o in self.lines if o.page == ln.page and o is not ln and o.dir == ln.dir]
        same_left = sum(abs(o.ink_bbox.x0 - ln.ink_bbox.x0) < tol for o in others)
        same_right = sum(abs(o.ink_bbox.x1 - ln.ink_bbox.x1) < tol for o in others)
        return "right" if same_right > same_left else "left"

    def _tokenize(self, text: str, ligs: set) -> list[str]:
        out, i = [], 0
        lig_sorted = sorted(ligs, key=len, reverse=True)
        while i < len(text):
            for lg in lig_sorted:
                if text.startswith(lg, i):
                    out.append(lg)
                    i += len(lg)
                    break
            else:
                out.append(text[i])
                i += 1
        return out

    def _fallback(self, font_xref: int) -> FallbackFont | None:
        if font_xref in self.fallbacks:
            return self.fallbacks[font_xref]
        sf = self.fonts.get(font_xref)
        found = self.system_fonts.find(sf.name if sf else "", sf.flags if sf else 0)
        fb = None
        if found:
            path, idx, quality = found
            tt = TTFont(path, fontNumber=idx) if path.lower().endswith((".ttc", ".otc")) else TTFont(path)
            order = tt.getGlyphOrder()
            gid_of = {g: i for i, g in enumerate(order)}
            cmap = {u: gid_of[g] for u, g in tt["cmap"].getBestCmap().items()}
            hmtx = {gid_of[g]: v[0] for g, v in tt["hmtx"].metrics.items()}
            fb = FallbackFont(path, idx, quality, cmap, tt["head"].unitsPerEm, hmtx)
            if sf and quality != "same-font":
                ratios = [adv / (hmtx[cmap[ord(t)]] / fb.upem) for t, adv in sf.observed_adv.items()
                          if len(t) == 1 and ord(t) in cmap and hmtx.get(cmap[ord(t)]) and not t.isspace()]
                if ratios:
                    fb.hscale = statistics.median(ratios)
            self.warnings.append(f"Police '{sf.name if sf else '?'}' : glyphes manquants complétés avec "
                                 f"{Path(path).name} ({quality}, échelle horizontale {fb.hscale:.3f})")
        else:
            self.warnings.append(f"Aucune police de secours trouvée pour '{sf.name if sf else '?'}'")
        self.fallbacks[font_xref] = fb
        return fb

    def _place_one(self, text, style: Style, src: Glyph | None = None, siblings=()) -> list[Placed]:
        """Choisit police + glyphe pour un fragment de texte (peut renvoyer plusieurs glyphes).

        Ordre : police d'origine -> polices « sœurs » de la ligne (autre sous-ensemble de la
        même police, ou autre police Type3 du même texte) -> police complète du système.
        Cibles : ("src", xref) écrit des codes dans l'objet police d'origine ; ("emb", xref)
        ré-embarque son programme (codes = gid) ; ("fb", xref) police de secours.
        """
        sf = self.fonts.get(style.font)
        if src is not None and sf is not None:                  # glyphe inchangé
            if src.code is not None:
                return [Placed(text, src.code, ("src", style.font), style, (0, 0), (1, 0), src.advance)]
            if sf.embeddable and src.gid is not None:
                return [Placed(text, src.gid, ("emb", style.font), style, (0, 0), (1, 0), src.advance)]
        for fx in [style.font] + [x for x in siblings if x != style.font]:
            f = self.fonts.get(fx)
            if f is None or (fx != style.font and (sf is None or (f.subtype, f.name) != (sf.subtype, sf.name))):
                continue
            hit = f.lookup(text)
            if hit is None:
                continue
            kind, code = hit
            style = dataclasses.replace(style, font=fx)
            if kind == "src":
                adv = f.widths.get(code, f.default_width) * style.size
            else:
                adv = f.observed_adv.get(text, f.adv_em.get(code, 0.5)) * style.size
            return [Placed(text, code, (kind, fx), style, (0, 0), (1, 0), adv)]
        fb = self._fallback(style.font)
        out = []
        for ch in text:
            if fb and ord(ch) in fb.cmap:
                gid = fb.cmap[ord(ch)]
                fb.needed.add(gid)
                adv = fb.hmtx.get(gid, 0) / fb.upem * style.size * fb.hscale
                out.append(Placed(ch, gid, ("fb", style.font), style, (0, 0), (1, 0), adv, fb.hscale))
            elif ch.isspace():
                out.append(Placed(ch, None, ("virtual",), style, (0, 0), (1, 0), style.spacewidth))
            else:
                self.warnings.append(f"Caractère {ch!r} introuvable dans toutes les polices disponibles")
        return out

    def _layout(self, ln: Line, new_text: str, anchor: str) -> list[Placed]:
        old = ln.glyphs
        s_old = [ln.along(g.origin) for g in old]
        extra_old = [s_old[i + 1] - s_old[i] - old[i].advance for i in range(len(old) - 1)]
        track = self._tracking(old, extra_old)
        space_extras = [e for i, e in enumerate(extra_old) if old[i].text == " "]
        space_extra = statistics.median(space_extras) if space_extras else None
        ligs = set().union(*[self.fonts[g.style.font].ligatures for g in old if g.style.font in self.fonts])
        new_tokens = self._tokenize(new_text, ligs)

        items = []   # (texte, index source si identique, index de style)
        sm = difflib.SequenceMatcher(None, [g.text for g in old], new_tokens, autojunk=False)
        for tag, i1, i2, j1, j2 in sm.get_opcodes():
            if tag == "equal":
                items += [(new_tokens[j1 + k], i1 + k, i1 + k) for k in range(i2 - i1)]
            elif tag in ("replace", "insert"):
                for k in range(j2 - j1):
                    si = i1 + min(k, i2 - i1 - 1) if i2 > i1 else max(i1 - 1, 0)
                    items.append((new_tokens[j1 + k], None, si))

        siblings = list(dict.fromkeys(g.style.font for g in old))
        placed, src_idx, perps, dups = [], [], [], []
        for text, si, sty in items:
            g = old[sty]
            if si is not None and g.gid is None:
                ps = [Placed(g.text, None, ("virtual",), g.style, (0, 0), (1, 0), g.advance)]
            elif si is not None:
                ps = self._place_one(text, g.style, src=g)
            else:
                ps = self._place_one(text, g.style, siblings=siblings)
            for k, p in enumerate(ps):
                placed.append(p)
                src_idx.append(si if k == 0 else None)
                perps.append(ln.perp(g.origin))
                dups.append(g.dups)

        if not placed:
            return []
        # Structure du flux : un glyphe inchangé qui suivait son voisin dans la même chaîne
        # Tj/TJ y reste ; sinon (et pour chaque nouveau mot) on repositionne en absolu.
        last_src, after_space = None, True
        for p, si_k in zip(placed, src_idx):
            if p.gid is None:
                after_space = True
                continue
            sf0 = self.fonts.get(p.style.font)
            if si_k is not None and sf0 is not None and sf0.probed:
                g0 = old[si_k]
                p.anchor_here = not (g0.chained and last_src is not None and old[last_src].seq == g0.seq - 1)
            else:                                   # structure inconnue ou texte nouveau : par mot
                p.anchor_here = after_space
            after_space, last_src = p.text.isspace(), si_k
        pos = [0.0]
        for j in range(len(placed) - 1):
            a, b = placed[j], placed[j + 1]
            if src_idx[j] is not None and src_idx[j + 1] == src_idx[j] + 1:
                gap = extra_old[src_idx[j]]                     # paire inchangée : écart d'origine exact
            elif a.text == " " and space_extra is not None:
                gap = space_extra
            else:
                gap = track + self.kern.get((a.style.font, a.text, b.text), 0.0) * a.style.size
            pos.append(pos[-1] + a.advance + gap)

        def visual_end(glyph_pos, glyphs):   # fin du dernier glyphe visible
            ink = [(x, g) for x, g in zip(glyph_pos, glyphs) if not g.text.isspace()]
            return ink[-1][0] + ink[-1][1].advance if ink else 0.0
        old_len, new_len = visual_end(s_old, old), visual_end(pos, placed)
        if anchor == "auto":
            anchor = self._guess_anchor(ln)
        shift = 0.0
        if anchor == "right":
            shift = old_len - new_len
        elif anchor == "center":
            shift = (old_len - new_len) / 2
        elif anchor == "justify":
            spaces = [j for j in range(len(placed) - 1) if placed[j].text == " "]
            if spaces:
                delta, acc = (old_len - new_len) / len(spaces), 0.0
                for j in range(1, len(placed)):
                    if placed[j - 1].text == " ":
                        acc += delta
                    pos[j] += acc

        d, n = ln.dir, (-ln.dir[1], ln.dir[0])
        o = ln.origin
        result, layers = [], []
        for p, s, pp, dd in zip(placed, pos, perps, dups):
            p.origin = (o[0] + d[0] * (s + shift) + n[0] * pp, o[1] + d[1] * (s + shift) + n[1] * pp)
            p.dir = d
            result.append(p)
            for da, dp, dgid, dstyle in dd:              # redessiner les doublons (faux gras, ombre)
                if p.gid is not None:
                    layers.append(Placed(p.text, p.gid, p.target, dstyle,
                                         (p.origin[0] + d[0] * da + n[0] * dp, p.origin[1] + d[1] * da + n[1] * dp),
                                         d, p.advance, p.hscale, anchor_here=True))
        return result + layers                           # calque principal dessiné d'abord

    # --------------------------------------------------------------- écriture
    def _page_font_dict(self, page):
        """(objet, préfixe de clé, {nom: xref}) du dictionnaire /Font de la page."""
        kind, val = self.doc.xref_get_key(page.xref, "Resources")
        res = int(val.split()[0]) if kind == "xref" else None
        target, prefix = (res, "") if res else (page.xref, "Resources/")
        fkind, fval = self.doc.xref_get_key(target, prefix + "Font")
        if fkind == "xref":
            target, prefix = int(fval.split()[0]), ""
            text = self.doc.xref_object(target)
        else:
            text, prefix = (fval if fkind == "dict" else ""), prefix + "Font/"
        entries = {n: int(x) for n, x in re.findall(r"/([^\s/<>\[\]()]+)\s+(\d+)\s+0\s+R", text)}
        return target, prefix, entries, fkind

    def _font_resource(self, page, font_xref: int) -> str:
        """Nom de ressource de la police d'origine sur la page (ajouté si nécessaire).

        Lu directement dans /Resources/Font : après un enregistrement les objets sont
        renumérotés, et un nom fabriqué à partir d'un numéro peut déjà désigner une autre police.
        """
        target, prefix, entries, fkind = self._page_font_dict(page)
        for name, x in entries.items():
            if x == font_xref:
                return name
        n = 0
        while f"MLZR{font_xref}_{n}" in entries:
            n += 1
        name = f"MLZR{font_xref}_{n}"
        if fkind in ("xref", "dict"):
            self.doc.xref_set_key(target, f"{prefix}{name}", f"{font_xref} 0 R")
        else:
            self.doc.xref_set_key(target, prefix[:-1], f"<</{name} {font_xref} 0 R>>")
        return name

    def _write_font(self, page, target, cache, tounicode):
        key = (page.number, target)
        if key in cache:
            return cache[key]
        if target[0] == "src":
            sf = self.fonts[target[1]]
            wf = (self._font_resource(page, sf.xref), sf.code_bytes, sf.widths, sf.default_width, sf.xref, False)
        else:
            sf = self.fonts.get(target[1])
            buf = sf.buffer if target[0] == "emb" else self.fallbacks[target[1]].buffer
            # Nom de ressource inédit : réutiliser un nom existant (PDF déjà modifié une fois)
            # ferait pointer les nouveaux glyphes vers l'ancienne police.
            taken = set(self._page_font_dict(page)[2]) | {f[4] for f in page.get_fonts(full=True)}
            n, kind = 0, "E" if target[0] == "emb" else "F"
            while f"MLZ{kind}{target[1]}_{n}" in taken:
                n += 1
            tag = f"MLZ{kind}{target[1]}_{n}"
            fx = page.insert_font(fontname=tag, fontbuffer=buf)
            cid = _descendant(self.doc, fx)
            if sf and sf.name:                     # garder le nom d'origine (Acrobat, Word s'en servent)
                prefix = "".join(chr(65 + (fx * 7 + i * 3) % 26) for i in range(6))
                for x in (fx, cid):
                    self.doc.xref_set_key(x, "BaseFont", f"/{prefix}+{re.sub(r'[^A-Za-z0-9_.-]', '', sf.name)}")
            widths, dw = _parse_cid_widths(self.doc, cid)
            wf = (tag, 2, widths, dw, fx, True)
            tounicode.setdefault(fx, {})
        cache[key] = wf
        return wf

    def _emit(self, page, placed: list[Placed], cache, tounicode) -> bytes:
        inv = ~page.transformation_matrix
        ops = ["q", "BT"]
        cur_gs = None

        def run_key(p: Placed, wf):
            return (wf[4], p.style, p.hscale, p.dir, round(p.origin[0] * -p.dir[1] + p.origin[1] * p.dir[0], 3))

        runs, last = [], None
        for p in placed:
            if p.gid is None:        # espace implicite : seul le positionnement compte
                continue
            wf = self._write_font(page, p.target, cache, tounicode)
            k = run_key(p, wf)
            if last != k:
                runs.append((wf, []))
                last = k
            runs[-1][1].append(p)

        for wf, items in runs:
            resname, nbytes, widths, dw, fxref, owned = wf
            st, p0 = items[0].style, items[0]
            col = " ".join(f"{c:.6g}" for c in st.color)
            op_f, op_s = {1: ("g", "G"), 3: ("rg", "RG"), 4: ("k", "K")}.get(st.colorspace, ("rg", "RG"))
            ops.append(f"{col} {op_f} {col} {op_s}")
            if st.opacity < 1 and cur_gs != st.opacity:
                ops.append(f"/{page._set_opacity(CA=st.opacity, ca=st.opacity)} gs")
                cur_gs = st.opacity
            ops.append(f"{st.render_mode} Tr")
            if st.linewidth:
                ops.append(f"{st.linewidth:g} w")
            ops.append(f"/{resname} 1 Tf")
            s, hs = st.size, p0.hscale
            tj, pen = [], 0.0
            for p in items:
                if p.anchor_here or not tj:
                    if tj:
                        ops.append("[" + " ".join(tj) + "] TJ")
                    o = pymupdf.Point(p.origin)
                    P0 = o * inv
                    dvec = (o + pymupdf.Point(p.dir)) * inv - P0
                    uvec = (o + pymupdf.Point(p.dir[1], -p.dir[0])) * inv - P0
                    ops.append(f"{dvec.x * s * hs:.6f} {dvec.y * s * hs:.6f} {uvec.x * s:.6f} "
                               f"{uvec.y * s:.6f} {P0.x:.5f} {P0.y:.5f} Tm")
                    o_al, tj, pen = p.origin[0] * p.dir[0] + p.origin[1] * p.dir[1], [], 0.0
                target = p.origin[0] * p.dir[0] + p.origin[1] * p.dir[1] - o_al
                adj = -(target - pen) / (s * hs) * 1000
                if abs(adj) > 1e-3:
                    tj.append(f"{adj:.3f}")
                tj.append(f"<{p.gid:0{nbytes * 2}X}>")
                # Ajustements calculés avec la largeur exacte (norme PDF). Comme la structure des
                # chaînes d'origine est reproduite, chaque lecteur (MuPDF arrondit, Acrobat/Chrome
                # non) applique ses propres arrondis exactement comme sur le document d'origine.
                pen = target + widths.get(p.gid, dw) * s * hs
                if owned:
                    tounicode[fxref][p.gid] = p.text
                else:                                  # code absent de la ToUnicode d'origine
                    sf = self.fonts[p.target[1]]
                    if sf.has_tounicode and p.gid not in sf.tu_codes:
                        tounicode.setdefault(("add", fxref), {})[p.gid] = p.text
            ops.append("[" + " ".join(tj) + "] TJ")
        ops += ["ET", "Q"]
        return ("\n".join(ops) + "\n").encode()

    def _append_stream(self, page, data: bytes):
        doc = self.doc
        xref = doc.get_new_xref()
        doc.update_object(xref, "<<>>")
        doc.update_stream(xref, data)
        conts = page.get_contents()
        doc.xref_set_key(page.xref, "Contents", "[" + " ".join(f"{c} 0 R" for c in conts + [xref]) + "]")

    def apply(self):
        """Applique toutes les modifications programmées."""
        layouts = defaultdict(list)
        for ln, text, anchor in self._edits:
            layouts[ln.page].append((ln, self._layout(ln, text, anchor)))
        self._subset_fallbacks()

        cache, tounicode = {}, {}
        for pno, items in layouts.items():
            page = self.doc[pno]
            for ln, _ in items:                    # 1. retirer uniquement les glyphes de la ligne
                for g in ln.glyphs:
                    if g.gid is None:
                        continue
                    for da, dp in [(0, 0)] + [(x[0], x[1]) for x in g.dups]:
                        d, n = ln.dir, (-ln.dir[1], ln.dir[0])
                        ro = g.raw_origin or g.origin     # position vue par MuPDF, qui efface
                        c = (ro[0] + d[0] * (g.advance / 2 + da) + n[0] * (dp - 0.3 * g.style.size),
                             ro[1] + d[1] * (g.advance / 2 + da) + n[1] * (dp - 0.3 * g.style.size))
                        r = max(0.05, min(g.advance * 0.2, g.style.size * 0.08))
                        page.add_redact_annot(pymupdf.Rect(c[0] - r, c[1] - r, c[0] + r, c[1] + r), fill=False, cross_out=False)
            page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE,
                                  graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,
                                  text=pymupdf.PDF_REDACT_TEXT_REMOVE)
            if not page.is_wrapped:                # 2. isoler le contenu existant (q ... Q)
                page.wrap_contents()
            placed = [p for _, ps in items for p in ps]
            if placed:                             # 3. réécrire avec la police d'origine
                self._append_stream(page, self._emit(page, placed, cache, tounicode))
        self._write_tounicode(tounicode)           # 4. copier/coller et recherche corrects
        self._edits.clear()

    def _subset_fallbacks(self):
        """Polices de secours : sous-ensemble en conservant les identifiants de glyphes."""
        for fb in (f for f in self.fallbacks.values() if f and f.needed):
            opts = ft_subset.Options()
            opts.retain_gids, opts.notdef_outline, opts.name_IDs, opts.font_number = True, True, ["*"], fb.index
            tt = ft_subset.load_font(fb.path, opts)
            sub = ft_subset.Subsetter(opts)
            sub.populate(gids=sorted(fb.needed))
            sub.subset(tt)
            bio = io.BytesIO()
            tt.save(bio)
            fb.buffer = bio.getvalue()

    def _write_tounicode(self, tounicode: dict):
        for fx, mapping in tounicode.items():
            if isinstance(fx, tuple):
                kind, tu = self.doc.xref_get_key(fx[1], "ToUnicode")
                if kind == "xref" and mapping:
                    tux = int(tu.split()[0])
                    old = self.doc.xref_stream(tux).decode("latin-1")
                    hexw = self.fonts[fx[1]].code_bytes * 2
                    block = "\n".join(f"<{c:0{hexw}X}> <{t.encode('utf-16-be').hex().upper()}>" for c, t in mapping.items())
                    self.doc.update_stream(tux, old.replace("endcmap", f"{len(mapping)} beginbfchar\n{block}\nendbfchar\nendcmap", 1).encode("latin-1"))
                continue
            if not mapping:
                continue
            kind, tu = self.doc.xref_get_key(fx, "ToUnicode")
            if kind == "xref":
                self.doc.update_stream(int(tu.split()[0]), _tounicode_cmap(mapping))
            else:                                  # MuPDF n'en crée pas toujours : on l'ajoute
                tux = self.doc.get_new_xref()
                self.doc.update_object(tux, "<<>>")
                self.doc.update_stream(tux, _tounicode_cmap(mapping))
                self.doc.xref_set_key(fx, "ToUnicode", f"{tux} 0 R")

    def save(self, path):
        self.apply()
        self.doc.save(path, garbage=3, deflate=True)


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #
def main(argv=None):
    import argparse
    ap = argparse.ArgumentParser(description="Détection et réécriture fidèle du texte d'un PDF")
    sub = ap.add_subparsers(dest="cmd", required=True)
    d = sub.add_parser("detect", help="exporter les lignes détectées en JSON")
    d.add_argument("pdf")
    r = sub.add_parser("replace", help="remplacer le texte d'une ligne")
    r.add_argument("pdf")
    r.add_argument("out")
    r.add_argument("--find", required=True, help="texte présent dans la ligne à modifier")
    r.add_argument("--to", required=True, help="nouveau texte de la ligne entière, ou du fragment avec --fragment")
    r.add_argument("--fragment", action="store_true", help="ne remplacer que le fragment --find")
    r.add_argument("--page", type=int)
    r.add_argument("--anchor", default="auto", choices=["auto", "left", "right", "center", "justify"])
    a = ap.parse_args(argv)
    eng = PdfTextEngine(a.pdf)
    if a.cmd == "detect":
        json.dump(eng.to_dict(), sys.stdout, ensure_ascii=False, indent=2)
        return
    ln = eng.find_line(a.find, a.page)
    eng.replace(ln, ln.text.replace(a.find, a.to) if a.fragment else a.to, a.anchor)
    eng.save(a.out)
    for w in eng.warnings:
        print("⚠", w, file=sys.stderr)


if __name__ == "__main__":
    main()
