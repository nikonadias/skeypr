import sys, os
sys.path.insert(0, '/tmp/ft')
from fontTools.ttLib import TTFont
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.recordingPen import DecomposingRecordingPen

APP = os.path.expanduser('~/Documents/SKeypr/skeypr-app')
SRC = APP + '/node_modules/@expo-google-fonts/nanum-myeongjo/%s/NanumMyeongjo_%s.ttf'
OUT = APP + '/assets/fonts/SkeyprSerif-%s.ttf'
os.makedirs(APP + '/assets/fonts', exist_ok=True)

MARKS = {'acute': 'áéíóúýÁÉÍÓÚÝ', 'grave': 'àèìòùÀÈÌÒÙ', 'circ': 'âêîôûÂÊÎÔÛ', 'tilde': 'ãñõÃÑÕ', 'dier': 'äëïöüÿÄËÏÖÜ', 'ring': 'åÅ', 'ced': 'çÇ'}
BASE = lambda ch: __import__('unicodedata').normalize('NFD', ch)[0]

def bounds(gs, name):
    p = BoundsPen(gs); gs[name].draw(p); return p.bounds

def contours(gs, name):
    rec = DecomposingRecordingPen(gs); gs[name].draw(rec)
    out, cur = [], []
    for op in rec.value:
        cur.append(op)
        if op[0] in ('closePath', 'endPath'):
            out.append(cur); cur = []
    return out

def replay(ops, pen):
    for name, args in ops:
        getattr(pen, name)(*args)

def contour_bounds(ops):
    pts = [p for _, a in ops for p in a if p]
    return min(x for x, _ in pts), min(y for _, y in pts), max(x for x, _ in pts), max(y for _, y in pts)

def rename(font, weight):
    """A modified font must not carry the Reserved Font Name (SIL OFL 1.1)."""
    style = 'Bold' if weight.startswith('700') else 'Regular'
    names = {1: 'SkeyprSerif', 2: style, 3: 'SkeyprSerif-' + style, 4: 'SkeyprSerif ' + style,
             6: 'SkeyprSerif-' + style, 16: 'SkeyprSerif', 17: style}
    table = font['name']
    for rec in list(table.names):
        if rec.nameID in names:
            table.setName(names[rec.nameID], rec.nameID, rec.platformID, rec.platEncID, rec.langID)
    for nid in (7, 8, 9, 11, 12):
        table.removeNames(nameID=nid)


def build(weight):
    font = TTFont(SRC % (weight, weight))
    gs = font.getGlyphSet()
    cmap = font.getBestCmap()
    glyf, hmtx = font['glyf'], font['hmtx']
    order = font.getGlyphOrder()
    x_h = bounds(gs, 'x')[3]
    cap_h = bounds(gs, 'H')[3]
    gap = 34

    def mark(kind, pen, cx, top):
        """Draw the accent centred on cx with its bottom at top + gap."""
        if kind in ('acute', 'grave'):
            b = bounds(gs, 'grave'); flip = -1 if kind == 'acute' else 1
            mid = (b[0] + b[2]) / 2
            gs['grave'].draw(TransformPen(pen, (flip, 0, 0, 1, cx - flip * mid, top + gap - b[1])))
        elif kind == 'circ':
            b = bounds(gs, 'asciicircum'); s = 0.62
            gs['asciicircum'].draw(TransformPen(pen, (s, 0, 0, s, cx - s * (b[0] + b[2]) / 2, top + gap - s * b[1])))
        elif kind == 'tilde':
            b = bounds(gs, 'asciitilde'); s = 0.62
            gs['asciitilde'].draw(TransformPen(pen, (s, 0, 0, s, cx - s * (b[0] + b[2]) / 2, top + gap + 8 - s * b[1])))
        elif kind == 'dier':
            b = bounds(gs, 'period'); s = 0.85; w = s * (b[2] - b[0]); sep = 62 + w / 2
            for dx in (-sep, sep):
                gs['period'].draw(TransformPen(pen, (s, 0, 0, s, cx + dx - s * (b[0] + b[2]) / 2, top + gap - s * b[1])))
        elif kind == 'ring':
            b = bounds(gs, 'o'); s = 0.34
            gs['o'].draw(TransformPen(pen, (s, 0, 0, s, cx - s * (b[0] + b[2]) / 2, top + gap - s * b[1])))
        elif kind == 'ced':
            b = bounds(gs, 'comma'); s = 0.9
            gs['comma'].draw(TransformPen(pen, (s, 0, 0, s, cx - s * (b[0] + b[2]) / 2, 0 - s * b[3] + 6)))

    def add(ch, draw, adv, lsb_from):
        name = 'uni%04X' % ord(ch)
        pen = TTGlyphPen(gs)
        draw(pen)
        g = pen.glyph()
        glyf[name] = g
        g.recalcBounds(glyf)
        hmtx[name] = (adv, getattr(g, 'xMin', 0) or 0)
        for t in font['cmap'].tables:
            if t.isUnicode():
                t.cmap[ord(ch)] = name

    added = 0
    for kind, chars in MARKS.items():
        for ch in chars:
            if ord(ch) in cmap:
                continue
            base = cmap[ord(BASE(ch))]
            b = bounds(gs, base)
            cx = (b[0] + b[2]) / 2
            top = cap_h if ch.isupper() else x_h
            adv = hmtx[base][0]
            def draw(pen, base=base, kind=kind, cx=cx, top=top, ch=ch):
                if ch in 'íìîïÍÌÎÏ' and ch.islower():
                    # Dotless i: the stem without its dot.
                    parts = sorted(contours(gs, base), key=lambda c: contour_bounds(c)[1])
                    replay(parts[0], pen)
                else:
                    gs[base].draw(pen)
                mark(kind, pen, cx, top)
            add(ch, draw, adv, base)
            added += 1
    for ch, src in (('¿', '?'), ('¡', '!')):
        if ord(ch) in cmap:
            continue
        base = cmap[ord(src)]
        b = bounds(gs, base)
        def draw(pen, base=base, b=b):
            gs[base].draw(TransformPen(pen, (-1, 0, 0, -1, b[0] + b[2], x_h)))
        add(ch, draw, hmtx[base][0], base)
        added += 1
    font['maxp'].numGlyphs = len(font.getGlyphOrder())
    rename(font, weight)
    # Scaled and flipped outlines carry no hints; leave the rest as shipped.
    font.save(OUT % weight)
    print(weight, 'added', added, os.path.getsize(OUT % weight))

build('400Regular')
build('700Bold')
