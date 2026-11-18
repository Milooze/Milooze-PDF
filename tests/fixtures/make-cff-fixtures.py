"""PDF de test avec une police CFF nue : Type1C (police simple) et CIDFontType0C (Type0 Identity-H)."""
import io, sys, zlib
from fontTools.ttLib import TTFont
from fontTools import subset

OUT = sys.argv[1]
LINES = ["Rapport d'essai : pièce NC1 contrôlée.", "Conclusion : conforme à la spécification."]
TEXT = "".join(LINES)

def sub(path, text):
    f = TTFont(path)
    opts = subset.Options(); opts.glyph_names = True; opts.notdef_outline = True; opts.name_IDs = ['*']; opts.layout_features = []
    s = subset.Subsetter(opts); s.populate(text=text); s.subset(f)
    return f

def pdf(objs):
    out = io.BytesIO(); out.write(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n"); offs = []
    for i, o in enumerate(objs, 1):
        offs.append(out.tell()); out.write(f"{i} 0 obj\n".encode()); out.write(o); out.write(b"\nendobj\n")
    x = out.tell(); out.write(f"xref\n0 {len(objs)+1}\n0000000000 65535 f \n".encode())
    for o in offs: out.write(f"{o:010d} 00000 n \n".encode())
    out.write(f"trailer\n<< /Size {len(objs)+1} /Root 1 0 R >>\nstartxref\n{x}\n%%EOF\n".encode())
    return out.getvalue()

def stream(data, extra=b""):
    c = zlib.compress(data)
    return b"<< /Length %d /Filter /FlateDecode %s >>\nstream\n" % (len(c), extra) + c + b"\nendstream"

def build(kind, font_path, base):
    f = sub(font_path, TEXT + " ")
    upm = f['head'].unitsPerEm
    cff = f['CFF '].compile(f)
    cmap = f.getBestCmap(); hmtx = f['hmtx'].metrics; order = f.getGlyphOrder()
    w = lambda g: round(hmtx[g][0] * 1000 / upm)
    bbox = f['head']; fb = [round(v * 1000 / upm) for v in (bbox.xMin, bbox.yMin, bbox.xMax, bbox.yMax)]
    desc = f"<< /Type /FontDescriptor /FontName /{base} /Flags 32 /FontBBox [{' '.join(map(str, fb))}] /ItalicAngle 0 /Ascent 969 /Descent -242 /CapHeight 727 /StemV 80 /FontFile3 6 0 R >>".encode()
    if kind == 'type1c':
        widths = []
        for code in range(32, 256):
            ch = bytes([code]).decode('cp1252', errors='replace')
            g = cmap.get(ord(ch)); widths.append(w(g) if g else 0)
        font = f"<< /Type /Font /Subtype /Type1 /BaseFont /{base} /FirstChar 32 /LastChar 255 /Widths [{' '.join(map(str, widths))}] /Encoding /WinAnsiEncoding /FontDescriptor 5 0 R >>".encode()
        enc = lambda s: b"(" + s.encode('cp1252').replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)") + b")"
        objs_extra = []
        ff3 = stream(cff, b"/Subtype /Type1C")
    else:
        gid = {ch: order.index(cmap[ord(ch)]) for ch in set(TEXT + " ")}
        W = " ".join(f"{g} [{w(order[g])}]" for g in sorted(set(gid.values())))
        font = f"<< /Type /Font /Subtype /Type0 /BaseFont /{base} /Encoding /Identity-H /DescendantFonts [7 0 R] /ToUnicode 8 0 R >>".encode()
        cid = f"<< /Type /Font /Subtype /CIDFontType0 /BaseFont /{base} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 5 0 R /DW 1000 /W [{W}] >>".encode()
        bf = "\n".join(f"<{g:04X}> <{ord(ch):04X}>" for ch, g in sorted(gid.items(), key=lambda kv: kv[1]))
        tu = f"/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange {len(gid)} beginbfchar\n{bf}\nendbfchar endcmap CMapName currentdict /CMap defineresource pop end end".encode()
        enc = lambda s: b"<" + "".join(f"{gid[ch]:04X}" for ch in s).encode() + b">"
        objs_extra = [cid, stream(tu)]
        ff3 = stream(cff, b"/Subtype /CIDFontType0C")
    content = b"BT /F1 16 Tf 72 760 Td " + enc(LINES[0]) + b" Tj 0 -26 Td " + enc(LINES[1]) + b" Tj ET"
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 9 0 R >>",
        font, desc, ff3,
    ] + objs_extra
    while len(objs) < 8: objs.append(b"null")
    objs.append(stream(content))
    open(f"{OUT}/{kind}.pdf", "wb").write(pdf(objs))
    print(kind, len(cff), "bytes of CFF")

build('type1c', '/usr/share/fonts/opentype/inter/Inter-Regular.otf', 'ABCDEF+Inter-Regular')
build('cid0c', '/usr/share/fonts/opentype/inter/Inter-Bold.otf', 'GHIJKL+Inter-Bold')
