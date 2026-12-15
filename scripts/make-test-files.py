#!/usr/bin/env python3
"""
Builds a device-test library: several real files of every format StackRead
opens, one folder per family, so each folder can be imported as a group
("+ New group" > Import a folder).

    python scripts/make-test-files.py [output-dir]      (default: test-library/)

Every file is a genuine document built to its format's layout, never a renamed
stub, so opening it runs the app's real converter. Each one carries a marker
word ("marker: xxxx") so library and in-document search can be checked by hand.

Needs Pillow (pictures, TIFF, comics, the scanned PDF) and Node with the app's
own `xlsx` package (spreadsheets). HEIC/HEIF are not made: Pillow cannot write
them without pillow-heif; a photo from the phone's camera tests that path.

Dev-only: not part of the app or any build.
"""
import base64
import hashlib
import io
import json
import os
import random
import shutil
import struct
import subprocess
import sys
import tarfile
import textwrap
import zipfile
from email.utils import formatdate
from xml.sax.saxutils import escape

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'test-library'))
FIXTURES = os.path.join(ROOT, 'src', '__tests__', 'fixtures')
rng = random.Random(7)
made = []


def write(folder, name, data):
    d = os.path.join(OUT, folder)
    os.makedirs(d, exist_ok=True)
    p = os.path.join(d, name)
    with open(p, 'wb') as f:
        f.write(data.encode('utf-8') if isinstance(data, str) else data)
    made.append((folder, name, len(data.encode('utf-8') if isinstance(data, str) else data)))


def fixture(folder, src, name):
    with open(os.path.join(FIXTURES, src), 'rb') as f:
        write(folder, name, f.read())


# ---------------------------------------------------------------- prose

SENTENCES = [
    'The harbour was quiet in the hour before the ferries began to run.',
    'She kept her notes in a small grey book that had outlived three cameras.',
    'Nobody on the committee had read the appendix, and it showed.',
    'Rain moved across the valley in slow, deliberate curtains.',
    'The algorithm converged after forty iterations, which surprised everyone.',
    'He measured the room twice and still ordered the wrong carpet.',
    'A lighthouse is a promise made to strangers.',
    'The market opened late because the baker had overslept.',
    'Each chapter of the report began with a question it never fully answered.',
    'Ink stains on the desk recorded a decade of deadlines.',
    'The train climbed through pine forest and out into bright snow.',
    'Most bugs are simple once you can see them; the work is in the seeing.',
    'They argued about the map until the coastline itself seemed uncertain.',
    'A good index is a second, quieter table of contents.',
    'The orchestra tuned for longer than the overture lasted.',
    'Her grandmother had planted the pear tree the year the war ended.',
    'Every measurement carried an error bar, and every error bar a story.',
    'The library smelled of dust, glue and late afternoon sun.',
    'At the summit the wind took the words out of their mouths.',
    'He wrote the letter three times and sent the first version.',
    'The experiment failed in an interesting way, which is the best kind of failure.',
    'Streetlights came on one by one along the canal.',
    'The recipe called for patience, which was not on the shopping list.',
    'Footnotes multiplied until the text was an island in a sea of small print.',
    'A cat watched the proceedings from the windowsill with total indifference.',
    'The bridge was older than the town that had grown up around it.',
    'Somewhere below deck a radio played an old song about leaving.',
    'Her proof was elegant, short and, as it turned out, wrong.',
    'The cartographer drew the river first and the borders last.',
    'Snow muffled the city until even the traffic sounded polite.',
]


def para(n=5):
    return ' '.join(rng.choice(SENTENCES) for _ in range(n))


def paras(count, n=5):
    return [para(n) for _ in range(count)]


# ---------------------------------------------------------------- pictures

def font(size):
    for name in ('arial.ttf', 'DejaVuSans.ttf', 'segoeui.ttf'):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            pass
    return ImageFont.load_default(size=size)


def picture(w, h, hue, label, sub=''):
    """A gradient picture with shapes and a large label, so scaling and panning are visible."""
    img = Image.new('RGB', (w, h))
    px = ImageDraw.Draw(img)
    r0, g0, b0 = hue
    for y in range(h):
        t = y / max(1, h - 1)
        px.line([(0, y), (w, y)], fill=(int(r0 * (1 - t) + 20 * t), int(g0 * (1 - t) + 20 * t), int(b0 * (1 - t) + 40 * t)))
    for i in range(14):
        x, y = rng.randrange(w), rng.randrange(h)
        s = rng.randrange(max(20, min(w, h) // 20), max(40, min(w, h) // 5))
        c = (rng.randrange(256), rng.randrange(256), rng.randrange(256))
        (px.ellipse if i % 2 else px.rectangle)([x, y, x + s, y + s], outline=c, width=max(2, s // 12))
    # A grid of corner marks: the image's real edges must be reachable when zoomed.
    for (cx, cy) in ((0, 0), (w - 60, 0), (0, h - 60), (w - 60, h - 60)):
        px.rectangle([cx, cy, cx + 59, cy + 59], fill=(255, 214, 10))
    big = font(max(28, min(w, h) // 9))
    px.text((w / 2, h / 2), label, font=big, fill='white', anchor='mm', stroke_width=3, stroke_fill='black')
    if sub:
        px.text((w / 2, h / 2 + min(w, h) // 7), sub, font=font(max(16, min(w, h) // 22)), fill='white', anchor='mm')
    return img


def encode(img, fmt, **kw):
    b = io.BytesIO()
    img.save(b, fmt, **kw)
    return b.getvalue()


def comic_page(n, total, title, hue):
    w, h = 900, 1350
    img = Image.new('RGB', (w, h), (250, 247, 240))
    d = ImageDraw.Draw(img)
    panels = [(40, 40, 860, 480), (40, 510, 440, 940), (470, 510, 860, 940), (40, 970, 860, 1300)]
    for i, (x0, y0, x1, y1) in enumerate(panels):
        tint = tuple(min(255, c + 30 * i) for c in hue)
        d.rectangle([x0, y0, x1, y1], fill=tint, outline='black', width=6)
        d.ellipse([x0 + 40, y0 + 40, x0 + 160, y0 + 160], fill='white', outline='black', width=4)
    d.text((450, 260), title, font=font(54), fill='white', anchor='mm', stroke_width=3, stroke_fill='black')
    d.text((450, 1135), f'Page {n} of {total}', font=font(64), fill='black', anchor='mm')
    return img


# ---------------------------------------------------------------- zip helpers

def zipped(entries, first_stored=None):
    b = io.BytesIO()
    with zipfile.ZipFile(b, 'w', zipfile.ZIP_DEFLATED) as z:
        if first_stored:
            z.writestr(zipfile.ZipInfo(first_stored[0]), first_stored[1], compress_type=zipfile.ZIP_STORED)
        for name, data in entries.items():
            z.writestr(name, data)
    return b.getvalue()


# ---------------------------------------------------------------- PDF

PAD = bytes.fromhex('28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A')


def rc4(key, data):
    s = list(range(256))
    j = 0
    for i in range(256):
        j = (j + s[i] + key[i % len(key)]) % 256
        s[i], s[j] = s[j], s[i]
    i = j = 0
    out = bytearray()
    for byte in data:
        i = (i + 1) % 256
        j = (j + s[i]) % 256
        s[i], s[j] = s[j], s[i]
        out.append(byte ^ s[(s[i] + s[j]) % 256])
    return bytes(out)


def pdf_str(t):
    return t.replace('\\', '\\\\').replace('(', '\\(').replace(')', '\\)')


def pdf(title, sections, password=None, landscape_every=0):
    """A text PDF (Helvetica, real extractable text) with bookmarks per section.

    `password` encrypts it with the standard 40-bit RC4 handler (user password
    `password`, owner password "owner"), which pdfium opens after asking.
    """
    pages = []  # list of (width, height, [ops])
    marks = []  # (heading, page index)

    def new_page():
        landscape = landscape_every and (len(pages) + 1) % landscape_every == 0
        w, h = (792, 612) if landscape else (612, 792)
        pages.append([w, h, []])
        return [72, h - 72]

    pos = new_page()
    for heading, body in sections:
        if pos[1] < 200:
            pos = new_page()
        marks.append((heading, len(pages) - 1))
        pages[-1][2].append(f'BT /F2 18 Tf {pos[0]} {pos[1]} Td ({pdf_str(heading)}) Tj ET')
        pos[1] -= 34
        for p in body:
            width = int((pages[-1][0] - 144) / 5.6)
            for line in textwrap.wrap(p, width) + ['']:
                # A new page only for a line that has text: a paragraph's
                # trailing gap at the foot of a page made a near-blank page.
                if pos[1] < 72 and line:
                    pos = new_page()
                if line:
                    pages[-1][2].append(f'BT /F1 11 Tf {pos[0]} {pos[1]} Td ({pdf_str(line)}) Tj ET')
                pos[1] -= 15
    for i, pg in enumerate(pages):
        pg[2].append(f'BT /F1 9 Tf {pg[0] / 2 - 20} 36 Td (Page {i + 1} of {len(pages)}) Tj ET')

    objs = {}  # num -> bytes (without "n 0 obj")
    n_pages = len(pages)
    first_page = 5
    page_nums = [first_page + 2 * i for i in range(n_pages)]
    objs[1] = b'<< /Type /Catalog /Pages 2 0 R' + (b' /Outlines 4 0 R /PageMode /UseOutlines' if marks and not password else b'') + b' >>'
    objs[2] = ('<< /Type /Pages /Count %d /Kids [%s] >>' % (n_pages, ' '.join(f'{n} 0 R' for n in page_nums))).encode()
    objs[3] = b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'
    font_bold = first_page + 2 * n_pages
    for i, (w, h, ops) in enumerate(pages):
        n = page_nums[i]
        objs[n] = (f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w} {h}] '
                   f'/Resources << /Font << /F1 3 0 R /F2 {font_bold} 0 R >> >> /Contents {n + 1} 0 R >>').encode()
        objs[n + 1] = '\n'.join(ops).encode('latin-1')  # stream body, wrapped below
    objs[font_bold] = b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'
    streams = {page_nums[i] + 1 for i in range(n_pages)}

    if marks and not password:
        first = font_bold + 1
        items = [first + i for i in range(len(marks))]
        objs[4] = f'<< /Type /Outlines /First {items[0]} 0 R /Last {items[-1]} 0 R /Count {len(items)} >>'.encode()
        for i, (heading, pi) in enumerate(marks):
            d = f'<< /Title ({pdf_str(heading)}) /Parent 4 0 R /Dest [{page_nums[pi]} 0 R /XYZ null null null]'
            if i > 0:
                d += f' /Prev {items[i - 1]} 0 R'
            if i < len(items) - 1:
                d += f' /Next {items[i + 1]} 0 R'
            objs[items[i]] = (d + ' >>').encode()
    else:
        objs[4] = b'<< /Type /Outlines /Count 0 >>'

    file_id = hashlib.md5(title.encode()).digest()
    key = None
    encrypt_num = None
    if password:
        P = -4
        okey = hashlib.md5((b'owner' + PAD)[:32]).digest()[:5]
        O = rc4(okey, (password.encode() + PAD)[:32])
        key = hashlib.md5((password.encode() + PAD)[:32] + O + struct.pack('<i', P) + file_id).digest()[:5]
        U = rc4(key, PAD)
        encrypt_num = max(objs) + 1
        objs[encrypt_num] = f'<< /Filter /Standard /V 1 /R 2 /O <{O.hex()}> /U <{U.hex()}> /P {P} >>'.encode()

    out = bytearray(b'%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')
    offsets = {}
    for num in sorted(objs):
        offsets[num] = len(out)
        body = objs[num]
        if num in streams:
            if key:
                body = rc4(hashlib.md5(key + struct.pack('<I', num)[:3] + b'\x00\x00').digest()[:10], body)
            out += f'{num} 0 obj\n<< /Length {len(body)} >>\nstream\n'.encode() + body + b'\nendstream\nendobj\n'
        else:
            out += f'{num} 0 obj\n'.encode() + body + b'\nendobj\n'
    xref = len(out)
    size = max(objs) + 1
    out += f'xref\n0 {size}\n0000000000 65535 f \n'.encode()
    for num in range(1, size):
        out += (f'{offsets[num]:010d} 00000 n \n' if num in offsets else '0000000000 65535 f \n').encode()
    trailer = f'<< /Size {size} /Root 1 0 R /ID [<{file_id.hex()}> <{file_id.hex()}>]'
    if encrypt_num:
        trailer += f' /Encrypt {encrypt_num} 0 R'
    out += f'trailer\n{trailer} >>\nstartxref\n{xref}\n%%EOF\n'.encode()
    return bytes(out), n_pages


def sections(n, per, prefix='Chapter', marker=None):
    out = []
    for i in range(n):
        body = paras(per)
        if marker and i == 0:
            body.insert(0, f'Search marker for this document: {marker}.')
        out.append((f'{prefix} {i + 1}', body))
    return out


# ---------------------------------------------------------------- EPUB

XHTML = ('<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n'
         '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">'
         '<head><title>{t}</title><link rel="stylesheet" href="style.css" type="text/css"/></head><body>{b}</body></html>')

EPUB_CSS = ('body { font-family: serif; line-height: 1.5; }\nh1 { text-align: center; margin: 2em 0 1em; }\n'
            'p { text-indent: 1.4em; margin: 0; }\n.first { text-indent: 0; }\nblockquote { font-style: italic; margin: 1em 2em; }\n'
            'img { max-width: 100%; }\n')


def epub3(title, author, chapters, marker, cover=None, page_every=3):
    """EPUB 3: nav.xhtml with a toc and a publisher page-list, pagebreak markers in the text."""
    files = {'OEBPS/style.css': EPUB_CSS}
    manifest = ['<item id="css" href="style.css" media-type="text/css"/>',
                '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>']
    spine, toc, plist = [], [], []
    page = 1
    if cover:
        files['OEBPS/cover.jpg'] = cover
        manifest.append('<item id="cover" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/>')
        files['OEBPS/cover.xhtml'] = XHTML.format(t='Cover', b='<div style="text-align:center"><img src="cover.jpg" alt="Cover"/></div>')
        manifest.append('<item id="coverpage" href="cover.xhtml" media-type="application/xhtml+xml"/>')
        spine.append('<itemref idref="coverpage"/>')
    for i, (head, body) in enumerate(chapters):
        name = f'ch{i + 1:02d}.xhtml'
        parts = [f'<h1 id="c{i + 1}">{escape(head)}</h1>']
        if i == 0:
            parts.append(f'<p class="first">Search marker: <b>{marker}</b>.</p>')
        for j, p in enumerate(body):
            if j % page_every == 0:
                parts.append(f'<span epub:type="pagebreak" id="pg{page}" title="{page}"/>')
                plist.append(f'<li><a href="{name}#pg{page}">{page}</a></li>')
                page += 1
            if j == 2:
                parts.append(f'<blockquote><p>{escape(rng.choice(SENTENCES))}</p></blockquote>')
            parts.append(f'<p{" class=\"first\"" if j == 0 else ""}>{escape(p)}</p>')
        files[f'OEBPS/{name}'] = XHTML.format(t=escape(head), b=''.join(parts))
        manifest.append(f'<item id="ch{i + 1}" href="{name}" media-type="application/xhtml+xml"/>')
        spine.append(f'<itemref idref="ch{i + 1}"/>')
        toc.append(f'<li><a href="{name}#c{i + 1}">{escape(head)}</a></li>')
    files['OEBPS/nav.xhtml'] = XHTML.format(
        t='Contents',
        b=f'<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>{"".join(toc)}</ol></nav>'
          f'<nav epub:type="page-list" hidden=""><ol>{"".join(plist)}</ol></nav>')
    files['OEBPS/content.opf'] = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">'
        '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
        f'<dc:identifier id="uid">urn:uuid:stackread-{marker}</dc:identifier><dc:title>{escape(title)}</dc:title>'
        f'<dc:creator>{escape(author)}</dc:creator><dc:language>en</dc:language>'
        '<meta property="dcterms:modified">2026-12-15T00:00:00Z</meta></metadata>'
        f'<manifest>{"".join(manifest)}</manifest><spine>{"".join(spine)}</spine></package>')
    files['META-INF/container.xml'] = (
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
        '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
    return zipped(files, ('mimetype', 'application/epub+zip'))


def epub2(title, author, chapters, marker):
    """EPUB 2: an NCX navMap (with a nested point) and an NCX pageList."""
    files = {'OPS/style.css': EPUB_CSS}
    manifest = ['<item id="css" href="style.css" media-type="text/css"/>',
                '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>']
    spine, nav, plist = [], [], []
    page, order = 1, 1
    for i, (head, body) in enumerate(chapters):
        name = f'chapter{i + 1}.html'
        parts = [f'<h1 id="c{i + 1}">{escape(head)}</h1>']
        if i == 0:
            parts.append(f'<p class="first">Search marker: <b>{marker}</b>.</p>')
        for j, p in enumerate(body):
            if j % 4 == 0:
                parts.append(f'<a id="p{page}"></a>')
                plist.append(f'<pageTarget id="pt{page}" type="normal" value="{page}" playOrder="{page}">'
                             f'<navLabel><text>{page}</text></navLabel><content src="{name}#p{page}"/></pageTarget>')
                page += 1
            if j == len(body) // 2:
                parts.append(f'<h2 id="s{i + 1}">Part two of {escape(head.lower())}</h2>')
            parts.append(f'<p>{escape(p)}</p>')
        files[f'OPS/{name}'] = ('<?xml version="1.0" encoding="utf-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml"><head>'
                                f'<title>{escape(head)}</title><link rel="stylesheet" href="style.css" type="text/css"/></head>'
                                f'<body>{"".join(parts)}</body></html>')
        manifest.append(f'<item id="c{i + 1}" href="{name}" media-type="application/xhtml+xml"/>')
        spine.append(f'<itemref idref="c{i + 1}"/>')
        sub = (f'<navPoint id="n{i + 1}s" playOrder="{order + 1}"><navLabel><text>Part two</text></navLabel>'
               f'<content src="{name}#s{i + 1}"/></navPoint>')
        nav.append(f'<navPoint id="n{i + 1}" playOrder="{order}"><navLabel><text>{escape(head)}</text></navLabel>'
                   f'<content src="{name}"/>{sub}</navPoint>')
        order += 2
    files['OPS/toc.ncx'] = ('<?xml version="1.0" encoding="utf-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">'
                            f'<head><meta name="dtb:uid" content="{marker}"/></head><docTitle><text>{escape(title)}</text></docTitle>'
                            f'<navMap>{"".join(nav)}</navMap><pageList><navLabel><text>Pages</text></navLabel>{"".join(plist)}</pageList></ncx>')
    files['OPS/content.opf'] = (
        '<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">'
        '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
        f'<dc:identifier id="uid">{marker}</dc:identifier><dc:title>{escape(title)}</dc:title>'
        f'<dc:creator>{escape(author)}</dc:creator><dc:language>en</dc:language></metadata>'
        f'<manifest>{"".join(manifest)}</manifest><spine toc="ncx">{"".join(spine)}</spine></package>')
    files['META-INF/container.xml'] = (
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
        '<rootfiles><rootfile full-path="OPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
    return zipped(files, ('mimetype', 'application/epub+zip'))


def chapters(n, per, names=None):
    return [((names[i] if names and i < len(names) else f'Chapter {i + 1}'), paras(per)) for i in range(n)]


# ---------------------------------------------------------------- Kindle / Palm

def pdb_file(name, type_creator, records):
    head = bytearray(78)
    head[0:len(name[:31])] = name[:31].encode('latin-1')
    struct.pack_into('>HH', head, 32, 0, 0)
    head[60:68] = type_creator
    struct.pack_into('>H', head, 76, len(records))
    offset = 78 + 8 * len(records) + 2
    table = bytearray()
    for i, r in enumerate(records):
        table += struct.pack('>II', offset, i)
        offset += len(r)
    return bytes(head) + bytes(table) + b'\x00\x00' + b''.join(records)


def text_records(data):
    return [data[i:i + 4096] for i in range(0, len(data), 4096)] or [b'']


def palmdoc(name, text):
    data = text.encode('cp1252')
    recs = text_records(data)
    rec0 = struct.pack('>HHIHHHH', 1, 0, len(data), len(recs), 4096, 0, 0)
    return pdb_file(name, b'TEXtREAd', [rec0] + recs)


def mobi6(title, html, marker):
    """MOBI 6, UTF-8, uncompressed text records; headings become the contents."""
    data = html.encode('utf-8')
    recs = text_records(data)
    mobi_len = 0xE8
    exth_items = [(100, b'StackRead test'), (503, title.encode('utf-8')), (524, b'en')]
    exth_body = b''.join(struct.pack('>II', t, len(v) + 8) + v for t, v in exth_items)
    exth = b'EXTH' + struct.pack('>II', 12 + len(exth_body), len(exth_items)) + exth_body
    exth += b'\x00' * ((4 - len(exth) % 4) % 4)
    name = title.encode('utf-8')
    rec0 = bytearray(16 + mobi_len)
    struct.pack_into('>HHIHHHH', rec0, 0, 1, 0, len(data), len(recs), 4096, 0, 0)
    rec0[16:20] = b'MOBI'
    struct.pack_into('>I', rec0, 20, mobi_len)
    struct.pack_into('>I', rec0, 24, 2)          # book
    struct.pack_into('>I', rec0, 28, 65001)      # UTF-8
    struct.pack_into('>I', rec0, 32, int(hashlib.md5(marker.encode()).hexdigest()[:8], 16))
    struct.pack_into('>I', rec0, 36, 6)          # file version
    struct.pack_into('>I', rec0, 0x50, len(recs) + 1)  # first non-book record
    struct.pack_into('>I', rec0, 0x54, len(rec0) + len(exth))
    struct.pack_into('>I', rec0, 0x58, len(name))
    struct.pack_into('>I', rec0, 0x5c, 9)         # English
    struct.pack_into('>I', rec0, 0x68, 6)         # min version
    struct.pack_into('>I', rec0, 0x6c, 0xFFFFFFFF)  # no images
    struct.pack_into('>I', rec0, 0x80, 0x40)      # has EXTH
    struct.pack_into('>H', rec0, 0xf2, 0)         # no trailing entries
    rec0 = bytes(rec0) + exth + name + b'\x00' * (4 - len(name) % 4)
    return pdb_file(title.replace(' ', '_'), b'BOOKMOBI', [rec0] + recs + [b'\xe9\x8e\r\n'])


def mobi_html(title, chs, marker):
    out = [f'<html><head><guide></guide></head><body><h1>{escape(title)}</h1><p>Search marker: <b>{marker}</b>.</p>']
    for head, body in chs:
        out.append('<mbp:pagebreak/>' + f'<h2>{escape(head)}</h2>')
        out += [f'<p>{escape(p)}</p>' for p in body]
    return ''.join(out) + '</body></html>'


# ---------------------------------------------------------------- Office / ODF

W_NS = ('xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"')


def w_p(text, style=None, bold_words=0, num=None):
    ppr = ''
    if style or num is not None:
        ppr = '<w:pPr>' + (f'<w:pStyle w:val="{style}"/>' if style else '') + \
              (f'<w:numPr><w:ilvl w:val="0"/><w:numId w:val="{num}"/></w:numPr>' if num is not None else '') + '</w:pPr>'
    words = text.split(' ')
    runs = ''
    if bold_words:
        runs += f'<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">{escape(" ".join(words[:bold_words]))} </w:t></w:r>'
        words = words[bold_words:]
    rest = ' '.join(words)
    half = len(rest) // 2
    cut = rest.find(' ', half)
    if cut > 0 and not style:
        runs += f'<w:r><w:t xml:space="preserve">{escape(rest[:cut])}</w:t></w:r>'
        runs += f'<w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">{escape(rest[cut:])}</w:t></w:r>'
    else:
        runs += f'<w:r><w:t xml:space="preserve">{escape(rest)}</w:t></w:r>'
    return f'<w:p>{ppr}{runs}</w:p>'


def docx(title, secs, marker, image=None, table=True):
    body = [w_p(title, 'Title'), w_p(f'Search marker: {marker}.', bold_words=2)]
    for i, (head, ps) in enumerate(secs):
        body.append(w_p(head, 'Heading1'))
        for j, p in enumerate(ps):
            body.append(w_p(p, bold_words=3 if j == 0 else 0))
            if j == 1:
                body.append(w_p('A subsection', 'Heading2'))
        if i == 0:
            body += [w_p(t, num=1) for t in ('First point in a bulleted list', 'Second point', 'Third point')]
            body += [w_p(t, num=2) for t in ('Step one', 'Step two', 'Step three')]
        if i == 1 and table:
            rows = [('Item', 'Quantity', 'Price'), ('Paper', '12', '4.50'), ('Ink', '3', '18.00'), ('Binding', '1', '9.99')]
            trs = ''.join('<w:tr>' + ''.join(f'<w:tc><w:p><w:r>{"<w:rPr><w:b/></w:rPr>" if r == 0 else ""}<w:t>{escape(c)}</w:t></w:r></w:p></w:tc>'
                                             for c in row) + '</w:tr>' for r, row in enumerate(rows))
            body.append('<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/>'
                        '<w:insideH w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders></w:tblPr>'
                        f'{trs}</w:tbl>')
        if i == 0 and image:
            body.append('<w:p><w:r><w:drawing><wp:inline><wp:extent cx="4572000" cy="3048000"/><wp:docPr id="1" name="Picture 1" descr="A test picture"/>'
                        '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>'
                        '<pic:nvPicPr><pic:cNvPr id="1" name="image1.png"/><pic:cNvPicPr/></pic:nvPicPr>'
                        '<pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/>'
                        '<a:ext cx="4572000" cy="3048000"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic>'
                        '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>')
    doc = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document {W_NS}><w:body>{"".join(body)}</w:body></w:document>'
    style = lambda sid, name, size: (f'<w:style w:type="paragraph" w:styleId="{sid}"><w:name w:val="{name}"/>'
                                     f'<w:rPr><w:b/><w:sz w:val="{size}"/></w:rPr></w:style>')
    styles = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
              '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
              '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
              + style('Title', 'Title', 48) + style('Heading1', 'heading 1', 32) + style('Heading2', 'heading 2', 26) + '</w:styles>')
    numbering = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                 '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                 '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum>'
                 '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>'
                 '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>')
    rels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
            '<Relationship Id="rIdNum" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>'
            + ('<Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>' if image else '')
            + '</Relationships>')
    files = {
        '[Content_Types].xml': ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                                '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                                '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>'
                                '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
                                '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
                                '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>'
                                '</Types>'),
        '_rels/.rels': ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
                        '</Relationships>'),
        'word/document.xml': doc,
        'word/styles.xml': styles,
        'word/numbering.xml': numbering,
        'word/_rels/document.xml.rels': rels,
    }
    if image:
        files['word/media/image1.png'] = image
    return zipped(files)


ODF_NS = ('xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
          'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" '
          'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" '
          'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" '
          'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" '
          'xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" '
          'xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" '
          'xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" '
          'xmlns:xlink="http://www.w3.org/1999/xlink" office:version="1.3"')


def odf(mime, body, auto_styles='', pictures=None):
    content = (f'<?xml version="1.0" encoding="UTF-8"?><office:document-content {ODF_NS}>'
               f'<office:automatic-styles>{auto_styles}</office:automatic-styles><office:body>{body}</office:body></office:document-content>')
    styles = f'<?xml version="1.0" encoding="UTF-8"?><office:document-styles {ODF_NS}><office:styles/></office:document-styles>'
    entries = ''.join(f'<manifest:file-entry manifest:full-path="Pictures/{n}" manifest:media-type="image/png"/>' for n in (pictures or {}))
    manifest = ('<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">'
                f'<manifest:file-entry manifest:full-path="/" manifest:media-type="{mime}"/>'
                '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>'
                f'<manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>{entries}</manifest:manifest>')
    files = {'content.xml': content, 'styles.xml': styles, 'META-INF/manifest.xml': manifest}
    for n, data in (pictures or {}).items():
        files[f'Pictures/{n}'] = data
    return zipped(files, ('mimetype', mime))


def odt(title, secs, marker, image=None):
    auto = ('<style:style style:name="B" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>'
            '<style:style style:name="I" style:family="text"><style:text-properties fo:font-style="italic"/></style:style>')
    parts = [f'<text:h text:outline-level="1">{escape(title)}</text:h>',
             f'<text:p>Search marker: <text:span text:style-name="B">{marker}</text:span>.</text:p>']
    for i, (head, ps) in enumerate(secs):
        parts.append(f'<text:h text:outline-level="2">{escape(head)}</text:h>')
        for j, p in enumerate(ps):
            a, b = p[:len(p) // 2], p[len(p) // 2:]
            parts.append(f'<text:p>{escape(a)}<text:span text:style-name="I">{escape(b)}</text:span></text:p>')
        if i == 0:
            parts.append('<text:list>' + ''.join(f'<text:list-item><text:p>{t}</text:p></text:list-item>'
                                                 for t in ('Apples', 'Pears', 'Quinces')) + '</text:list>')
            if image:
                parts.append('<text:p><draw:frame draw:name="pic" svg:width="12cm" svg:height="8cm">'
                             '<draw:image xlink:href="Pictures/pic.png" xlink:type="simple"/></draw:frame></text:p>')
        if i == 1:
            rows = [('City', 'Population'), ('Lisbon', '545,000'), ('Porto', '232,000'), ('Braga', '193,000')]
            parts.append('<table:table table:name="Cities"><table:table-column table:number-columns-repeated="2"/>'
                         + ''.join('<table:table-row>' + ''.join(f'<table:table-cell><text:p>{c}</text:p></table:table-cell>' for c in r)
                                   + '</table:table-row>' for r in rows) + '</table:table>')
    return odf('application/vnd.oasis.opendocument.text', f'<office:text>{"".join(parts)}</office:text>', auto,
               {'pic.png': image} if image else None)


def odp(title, slides, marker):
    pages = []
    for i, (head, points) in enumerate(slides):
        extra = f'<text:p>Search marker: {marker}</text:p>' if i == 0 else ''
        pages.append(f'<draw:page draw:name="Slide {i + 1}">'
                     f'<draw:frame presentation:class="title" svg:x="1cm" svg:y="1cm" svg:width="24cm" svg:height="3cm">'
                     f'<draw:text-box><text:p>{escape(head)}</text:p></draw:text-box></draw:frame>'
                     f'<draw:frame presentation:class="outline" svg:x="1cm" svg:y="5cm" svg:width="24cm" svg:height="12cm"><draw:text-box>'
                     f'{extra}<text:list>{"".join(f"<text:list-item><text:p>{escape(p)}</text:p></text:list-item>" for p in points)}</text:list>'
                     f'</draw:text-box></draw:frame></draw:page>')
    return odf('application/vnd.oasis.opendocument.presentation', f'<office:presentation>{"".join(pages)}</office:presentation>')


P_NS = ('xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"')
REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'


def p_sp(i, text_paras, ph=None, y=0):
    phx = f'<p:nvPr><p:ph type="{ph}"/></p:nvPr>' if ph else '<p:nvPr/>'
    ps = ''.join(f'<a:p><a:r><a:rPr lang="en-US"{" b=\"1\"" if ph == "title" else ""}/><a:t>{escape(t)}</a:t></a:r></a:p>' for t in text_paras)
    return (f'<p:sp><p:nvSpPr><p:cNvPr id="{i}" name="Shape {i}"/><p:cNvSpPr/>{phx}</p:nvSpPr>'
            f'<p:spPr><a:xfrm><a:off x="457200" y="{y}"/><a:ext cx="8229600" cy="1143000"/></a:xfrm></p:spPr>'
            f'<p:txBody><a:bodyPr/>{ps}</p:txBody></p:sp>')


def pptx(slides, marker):
    files = {}
    ct = ['<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
          '<Default Extension="xml" ContentType="application/xml"/>',
          '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>']
    ids, prels = [], []
    for i, (head, points, notes) in enumerate(slides):
        n = i + 1
        body = list(points) + ([f'Search marker: {marker}'] if i == 0 else [])
        tree = ('<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>'
                + p_sp(2, [head], 'title', 300000) + p_sp(3, body, 'body', 1600000))
        files[f'ppt/slides/slide{n}.xml'] = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld {P_NS}>'
                                             f'<p:cSld><p:spTree>{tree}</p:spTree></p:cSld></p:sld>')
        srels = ''
        if notes:
            files[f'ppt/notesSlides/notesSlide{n}.xml'] = (
                f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:notes {P_NS}><p:cSld><p:spTree>'
                '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>'
                + p_sp(2, [notes], 'body') + '</p:spTree></p:cSld></p:notes>')
            srels = f'<Relationship Id="rN" Type="{REL}/notesSlide" Target="../notesSlides/notesSlide{n}.xml"/>'
            ct.append(f'<Override PartName="/ppt/notesSlides/notesSlide{n}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>')
        files[f'ppt/slides/_rels/slide{n}.xml.rels'] = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                                                        f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{srels}</Relationships>')
        ct.append(f'<Override PartName="/ppt/slides/slide{n}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>')
        ids.append(f'<p:sldId id="{255 + n}" r:id="rId{n}"/>')
        prels.append(f'<Relationship Id="rId{n}" Type="{REL}/slide" Target="slides/slide{n}.xml"/>')
    files['ppt/presentation.xml'] = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation {P_NS}>'
                                     f'<p:sldIdLst>{"".join(ids)}</p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>')
    files['ppt/_rels/presentation.xml.rels'] = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                                                f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{"".join(prels)}</Relationships>')
    files['_rels/.rels'] = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                            f'<Relationship Id="rId1" Type="{REL}/officeDocument" Target="ppt/presentation.xml"/></Relationships>')
    files['[Content_Types].xml'] = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                                    f'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">{"".join(ct)}</Types>')
    return zipped(files)


# ---------------------------------------------------------------- FB2, RTF

def fb2(title, author, chs, marker, cover=None):
    first, last = author.split(' ', 1)
    secs = ''.join(f'<section><title><p>{escape(h)}</p></title>'
                   + (f'<p>Search marker: <strong>{marker}</strong>.</p>' if i == 0 else '')
                   + ''.join(f'<p>{escape(p)}</p>' for p in body)
                   + (f'<poem><stanza><v>{escape(rng.choice(SENTENCES))}</v><v>{escape(rng.choice(SENTENCES))}</v></stanza></poem>' if i == 1 else '')
                   + '</section>' for i, (h, body) in enumerate(chs))
    cover_ref = '<coverpage><image l:href="#cover.jpg"/></coverpage>' if cover else ''
    binary = f'<binary id="cover.jpg" content-type="image/jpeg">{base64.b64encode(cover).decode()}</binary>' if cover else ''
    return ('<?xml version="1.0" encoding="utf-8"?>\n'
            '<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">'
            f'<description><title-info><genre>prose</genre><author><first-name>{first}</first-name><last-name>{last}</last-name></author>'
            f'<book-title>{escape(title)}</book-title>{cover_ref}<lang>en</lang></title-info></description>'
            f'<body><title><p>{escape(title)}</p></title>{secs}</body>{binary}</FictionBook>')


def rtf(title, secs, marker):
    def esc(t):
        return t.replace('\\', '\\\\').replace('{', '\\{').replace('}', '\\}')
    out = ['{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0\\froman Times New Roman;}{\\f1\\fmodern Courier New;}}',
           '{\\colortbl;\\red200\\green30\\blue30;}',
           f'\\pard\\qc\\b\\fs40 {esc(title)}\\b0\\fs24\\par',
           f'\\pard Search marker: \\b {marker}\\b0 . Accents: caf\\\'e9, na\\\'efve, \\u8212? em dash, \\u8364? euro.\\par\\par']
    for head, ps in secs:
        out.append(f'\\pard\\b\\fs30 {esc(head)}\\b0\\fs24\\par')
        for j, p in enumerate(ps):
            a, b = p[:len(p) // 2], p[len(p) // 2:]
            colour = '\\cf1 ' if j == 1 else ''
            out.append(f'\\pard\\fi360 {colour}{esc(a)}\\i {esc(b)}\\i0\\cf0\\par')
    out.append('\\pard\\f1\\fs20 monospace line: for (i = 0; i < n; i++)\\f0\\fs24\\par}')
    return '\n'.join(out)


# ---------------------------------------------------------------- notebooks, mail, web

def notebook(title, marker, chart_png):
    def md(src):
        return {'cell_type': 'markdown', 'metadata': {}, 'source': src}

    def code(src, outputs, n):
        return {'cell_type': 'code', 'execution_count': n, 'metadata': {}, 'source': src, 'outputs': outputs}
    cells = [
        md([f'# {title}\n', '\n', f'Search marker: **{marker}**.\n', '\n', para(3)]),
        code(['import math\n', 'values = [math.sin(x / 5) for x in range(40)]\n', 'print(len(values), "samples")'],
             [{'output_type': 'stream', 'name': 'stdout', 'text': ['40 samples\n']}], 1),
        md(['## Results\n', '\n', '| x | sin(x) |\n', '|---|---|\n', '| 0 | 0.000 |\n', '| 1 | 0.841 |\n']),
        code(['{"mean": sum(values) / len(values), "max": max(values)}'],
             [{'output_type': 'execute_result', 'execution_count': 2, 'metadata': {},
               'data': {'text/plain': ["{'mean': 0.0731, 'max': 0.9995}"]}}], 2),
        code(['plot(values)'], [{'output_type': 'display_data', 'metadata': {},
                                 'data': {'image/png': base64.b64encode(chart_png).decode(), 'text/plain': ['<Figure>']}}], 3),
        code(['1 / 0'], [{'output_type': 'error', 'ename': 'ZeroDivisionError', 'evalue': 'division by zero',
                          'traceback': ['Traceback (most recent call last)', 'ZeroDivisionError: division by zero']}], 4),
        md(['## Discussion\n', '\n'] + [p + '\n\n' for p in paras(4)]),
    ]
    return json.dumps({'cells': cells, 'metadata': {'kernelspec': {'name': 'python3', 'display_name': 'Python 3', 'language': 'python'},
                                                    'language_info': {'name': 'python'}}, 'nbformat': 4, 'nbformat_minor': 5}, indent=1)


def eml_plain(subject, marker):
    body = '\r\n\r\n'.join(textwrap.fill(p, 76).replace('\n', '\r\n') for p in [f'Search marker: {marker}.'] + paras(4))
    return (f'From: Test Sender <sender@example.com>\r\nTo: Reader <reader@example.com>\r\nSubject: {subject}\r\n'
            f'Date: {formatdate(1765800000)}\r\nMessage-ID: <{marker}@example.com>\r\nMIME-Version: 1.0\r\n'
            'Content-Type: text/plain; charset="utf-8"\r\nContent-Transfer-Encoding: 8bit\r\n\r\n' + body + '\r\n')


def eml_rich(subject, marker, image):
    html = (f'<html><body><h2>{escape(subject)}</h2><p>Search marker: <b>{marker}</b>.</p>'
            + ''.join(f'<p>{escape(p)}</p>' for p in paras(3))
            + '<p><img src="cid:pic1@example.com" alt="inline picture" width="300"></p>'
            '<p><a href="https://example.com/">A link (must not navigate)</a></p></body></html>')
    plain = f'{subject}\r\n\r\nSearch marker: {marker}.\r\n'
    b64 = lambda data: '\r\n'.join(textwrap.wrap(base64.b64encode(data).decode(), 76))
    return (f'From: Newsletter <news@example.com>\r\nTo: Reader <reader@example.com>\r\nSubject: =?utf-8?B?{base64.b64encode(subject.encode()).decode()}?=\r\n'
            f'Date: {formatdate(1765900000)}\r\nMIME-Version: 1.0\r\nContent-Type: multipart/related; boundary="REL"\r\n\r\n'
            '--REL\r\nContent-Type: multipart/alternative; boundary="ALT"\r\n\r\n'
            '--ALT\r\nContent-Type: text/plain; charset="utf-8"\r\n\r\n' + plain + '\r\n'
            '--ALT\r\nContent-Type: text/html; charset="utf-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n' + b64(html.encode()) + '\r\n'
            '--ALT--\r\n\r\n--REL\r\nContent-Type: image/png\r\nContent-Transfer-Encoding: base64\r\nContent-ID: <pic1@example.com>\r\n\r\n'
            + b64(image) + '\r\n--REL\r\nContent-Type: text/plain; name="notes.txt"\r\nContent-Disposition: attachment; filename="notes.txt"\r\n\r\n'
            'An attachment.\r\n--REL--\r\n')


def mhtml(title, marker, image):
    html = (f'<html><head><title>{escape(title)}</title><link rel="stylesheet" href="https://example.com/style.css"></head><body>'
            f'<h1>{escape(title)}</h1><p>Search marker: <b>{marker}</b>.</p>'
            + ''.join(f'<p>{escape(p)}</p>' for p in paras(5))
            + '<img src="https://example.com/pic.png" alt="saved picture"></body></html>')
    qp = html.replace('=', '=3D')
    lines = []
    for line in qp.split('\n'):
        while len(line) > 75:
            lines.append(line[:75] + '=')
            line = line[75:]
        lines.append(line)
    b64 = '\r\n'.join(textwrap.wrap(base64.b64encode(image).decode(), 76))
    return ('From: <Saved by Blink>\r\nSnapshot-Content-Location: https://example.com/article\r\n'
            f'Subject: {title}\r\nMIME-Version: 1.0\r\nContent-Type: multipart/related; type="text/html"; boundary="----MultipartBoundary--X"\r\n\r\n'
            '------MultipartBoundary--X\r\nContent-Type: text/html\r\nContent-Transfer-Encoding: quoted-printable\r\n'
            'Content-Location: https://example.com/article\r\n\r\n' + '\r\n'.join(lines) + '\r\n\r\n'
            '------MultipartBoundary--X\r\nContent-Type: image/png\r\nContent-Transfer-Encoding: base64\r\n'
            'Content-Location: https://example.com/pic.png\r\n\r\n' + b64 + '\r\n\r\n------MultipartBoundary--X--\r\n')


# ================================================================ build

def main():
    if os.path.exists(OUT):
        shutil.rmtree(OUT)
    os.makedirs(OUT)

    covers = [encode(picture(600, 900, h, t, 'cover'), 'JPEG', quality=85) for h, t in
              (((40, 90, 200), 'Harbour'), ((160, 40, 120), 'Northern Line'), ((30, 140, 90), 'Long Novel'),
               ((200, 120, 30), 'FB2 Book'))]
    small_png = encode(picture(640, 420, (60, 110, 190), 'Figure 1'), 'PNG')

    # 01 PDF
    F = '01 PDF'
    data, n = pdf('Field Notes', sections(3, 5, 'Section', 'pdfnotes'))
    write(F, f'Field Notes ({n} pages).pdf', data)
    data, n = pdf('Annual Report', sections(16, 14, 'Chapter', 'pdfreport'), landscape_every=9)
    write(F, f'Annual Report ({n} pages, bookmarks, some landscape).pdf', data)
    write(F, 'Locked - password secret.pdf', pdf('Locked', sections(4, 6, 'Part', 'pdflocked'), password='secret')[0])
    scans = [picture(1240, 1754, (230, 225, 210), f'Scan {i + 1}', 'image-only page, no text') for i in range(4)]
    write(F, 'Scanned Pages (images only).pdf', encode(scans[0], 'PDF', save_all=True, append_images=scans[1:], resolution=150))
    data, n = pdf('Long Manual', sections(75, 16, 'Chapter', 'pdfmanual'))
    write(F, f'Long Manual ({n} pages).pdf', data)

    # 02 EPUB
    F = '02 EPUB'
    write(F, 'Harbour Lights (EPUB3, page list).epub', epub3('Harbour Lights', 'Ana Ferreira',
          chapters(8, 9, ['Arrival', 'The Ferry', 'Salt', 'Lanterns', 'The Storm', 'Repairs', 'Letters', 'Departure']), 'epubharbour', covers[0]))
    write(F, 'Northern Line (EPUB2, NCX).epub', epub2('Northern Line', 'Tom Hale', chapters(6, 10), 'epubnorthern'))
    write(F, 'The Long Novel (60 chapters).epub', epub3('The Long Novel', 'Mira Okafor', chapters(60, 18), 'epublong', covers[2], page_every=4))
    write(F, 'Short Story (no cover).epub', epub3('Short Story', 'Lee Park', chapters(1, 6, ['The Whole Story']), 'epubshort'))

    # 03 Kindle and Palm
    F = '03 Kindle and Palm'
    write(F, 'Salt and Iron.mobi', mobi6('Salt and Iron', mobi_html('Salt and Iron', chapters(8, 8), 'mobisalt'), 'mobisalt'))
    write(F, 'Glass Garden.azw', mobi6('Glass Garden', mobi_html('Glass Garden', chapters(5, 7), 'azwglass'), 'azwglass'))
    write(F, 'Paper Moon.prc', mobi6('Paper Moon', mobi_html('Paper Moon', chapters(4, 6), 'prcpaper'), 'prcpaper'))
    write(F, 'Palm Diary.pdb', palmdoc('Palm Diary', f'Palm Diary\n\nSearch marker: pdbdiary.\n\n' + '\n\n'.join(paras(30))))
    fixture(F, 'sample.azw3', 'KF8 sample.azw3')
    fixture(F, 'sample.mobi', 'Tool-made sample.mobi')
    fixture(F, 'sample.pdb', 'Tool-made sample.pdb')

    # 04 FB2
    F = '04 FB2'
    write(F, 'Winter Tales.fb2', fb2('Winter Tales', 'Ivan Petrov', chapters(6, 8), 'fbwinter', covers[3]))
    write(F, 'Small Hours.fb2', fb2('Small Hours', 'Olga Sokol', chapters(3, 5), 'fbsmall'))
    write(F, 'Zipped Tales.fbz', zipped({'Zipped Tales.fb2': fb2('Zipped Tales', 'Pavel Rook', chapters(4, 6), 'fbzipped')}))
    fixture(F, 'sample.fb2', 'Tool-made sample.fb2')

    # 05 Word, ODT, RTF
    F = '05 Word ODT RTF'
    write(F, 'Project Proposal (lists, table, picture).docx', docx('Project Proposal', sections(4, 5, 'Section'), 'docxproposal', small_png))
    write(F, 'Long Report (60 sections).docx', docx('Long Report', sections(60, 6, 'Part'), 'docxlong', table=True))
    fixture(F, 'locked.docx', 'Locked Word - password secret.docx')
    write(F, 'Meeting Minutes.odt', odt('Meeting Minutes', sections(3, 4, 'Item'), 'odtminutes', small_png))
    write(F, 'Garden Plan.odt', odt('Garden Plan', sections(5, 5, 'Bed'), 'odtgarden'))
    fixture(F, 'sample.odt', 'Tool-made sample.odt')
    write(F, 'Cover Letter.rtf', rtf('Cover Letter', sections(2, 4, 'Paragraph group'), 'rtfletter'))
    write(F, 'Lecture Notes.rtf', rtf('Lecture Notes', sections(8, 6, 'Lecture'), 'rtflecture'))
    fixture(F, 'sample.rtf', 'Tool-made sample.rtf')

    # 07 Slides
    F = '07 Slides'
    write(F, 'Quarterly Review.pptx', pptx([('Quarterly Review', ['Revenue up 12%', 'Two new markets', 'Hiring on plan'], 'Open with the headline.'),
                                            ('Product', ['Reader 2.0 shipped', 'Search is twice as fast'], None),
                                            ('Risks', ['Supplier delays', 'Currency'], 'Keep this short.'),
                                            ('Next steps', ['Ship the tablet layout', 'Start the audit'], None)], 'pptxreview'))
    write(F, 'Training Deck (20 slides).pptx', pptx([(f'Lesson {i + 1}', [rng.choice(SENTENCES) for _ in range(3)], para(2) if i % 3 == 0 else None)
                                                   for i in range(20)], 'pptxtraining'))
    fixture(F, 'sample.pptx', 'PowerPoint-made sample.pptx')
    write(F, 'Workshop.odp', odp('Workshop', [('Workshop', ['Welcome', 'Agenda']), ('Exercise 1', ['Read the brief', 'Sketch']),
                                              ('Exercise 2', ['Build', 'Test']), ('Wrap-up', ['Questions'])], 'odpworkshop'))
    fixture(F, 'sample.odp', 'Tool-made sample.odp')

    # 08 Images
    F = '08 Images'
    write(F, 'Landscape.jpg', encode(picture(2400, 1600, (40, 120, 200), 'JPG', '2400 x 1600'), 'JPEG', quality=88))
    write(F, 'Portrait.jpeg', encode(picture(1200, 1800, (200, 80, 60), 'JPEG', '1200 x 1800'), 'JPEG', quality=88))
    write(F, 'Very Tall Panorama.png', encode(picture(900, 5000, (30, 160, 120), 'TALL PNG', '900 x 5000 - pan to the yellow corners'), 'PNG'))
    write(F, 'Very Wide Panorama.png', encode(picture(5000, 800, (160, 60, 160), 'WIDE PNG', '5000 x 800'), 'PNG'))
    write(F, 'Tiny Icon.png', encode(picture(48, 48, (255, 120, 0), ''), 'PNG'))
    frames = [picture(480, 320, (40 + 50 * i, 80, 200 - 40 * i), f'Frame {i + 1}') for i in range(4)]
    write(F, 'Animated.gif', encode(frames[0], 'GIF', save_all=True, append_images=frames[1:], duration=500, loop=0))
    write(F, 'Picture.webp', encode(picture(1600, 1067, (90, 90, 200), 'WEBP'), 'WEBP', quality=85))
    write(F, 'Picture.bmp', encode(picture(800, 600, (120, 170, 40), 'BMP'), 'BMP'))
    write(F, 'Picture.avif', encode(picture(1600, 1067, (200, 60, 120), 'AVIF'), 'AVIF', quality=70))
    write(F, 'Vector Logo.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" width="400" height="300">'
                                 '<rect width="400" height="300" fill="#0e1a3b"/><circle cx="200" cy="150" r="90" fill="#ffd60a"/>'
                                 '<text x="200" y="165" font-size="48" text-anchor="middle" font-family="sans-serif" fill="#0e1a3b">SVG</text></svg>')
    write(F, 'SVG with script (must not run).svg',
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" onload="document.title=\'pwned\'">'
          '<script>document.documentElement.setAttribute("fill","red")</script>'
          '<rect width="400" height="300" fill="#30d158"/><text x="200" y="160" font-size="28" text-anchor="middle" fill="#000">'
          'Green = script did not run</text></svg>')
    pages = [picture(1200, 1600, (180 - 40 * i, 120, 60 + 50 * i), f'TIFF page {i + 1}') for i in range(3)]
    write(F, 'Three Pages.tiff', encode(pages[0], 'TIFF', save_all=True, append_images=pages[1:], compression='tiff_lzw'))
    write(F, 'Single Page.tif', encode(picture(1600, 1200, (60, 60, 60), 'TIF'), 'TIFF', compression='tiff_deflate'))
    fixture(F, 'fax.tiff', 'Fax (CCITT).tiff')

    # 09 Comics
    F = '09 Comics'
    for title, n, hue, ext in (('Orbit Issue 1', 12, (40, 90, 200), 'jpg'), ('Orbit Issue 2', 30, (200, 70, 60), 'jpg'),
                               ('Short Strip', 4, (40, 170, 110), 'png')):
        pages = {f'{title}/page{i + 1:03d}.{ext}': encode(comic_page(i + 1, n, title, hue), 'JPEG' if ext == 'jpg' else 'PNG', **({'quality': 80} if ext == 'jpg' else {}))
                 for i in range(n)}
        pages['ComicInfo.xml'] = f'<?xml version="1.0"?><ComicInfo><Title>{title}</Title><PageCount>{n}</PageCount></ComicInfo>'
        write(F, f'{title}.cbz', zipped(pages))
    for title, n, hue in (('Tar Comic A', 8, (120, 60, 180)), ('Tar Comic B', 5, (30, 130, 150))):
        b = io.BytesIO()
        with tarfile.open(fileobj=b, mode='w', format=tarfile.USTAR_FORMAT) as t:
            for i in range(n):
                data = encode(comic_page(i + 1, n, title, hue), 'JPEG', quality=80)
                info = tarfile.TarInfo(f'{i + 1:02d}.jpg')
                info.size = len(data)
                t.addfile(info, io.BytesIO(data))
        write(F, f'{title}.cbt', b.getvalue())
    fixture(F, 'sample.cbt', 'Tool-made sample.cbt')

    # 10 Text and code
    F = '10 Text and code'
    write(F, 'Plain Notes.txt', 'Plain Notes\n\nSearch marker: txtplain.\n\n' + '\n\n'.join(paras(25)))
    write(F, 'Huge Text (2 MB).txt', 'Huge Text\n\nSearch marker: txthuge.\n\n' + '\n\n'.join(paras(2600)))
    write(F, 'Cyrillic (windows-1251).txt', ('Кириллица в кодировке windows-1251.\n\nМаркер поиска: txtcyr.\n\n'
                                              'Съешь же ещё этих мягких французских булок, да выпей чаю.\n' * 30).encode('cp1251'))
    write(F, 'Japanese (Shift_JIS).txt', ('シフトJISのテキストです。検索マーカー: txtsjis\n\n'
                                          'いろはにほへと　ちりぬるを　わかよたれそ　つねならむ\n' * 30).encode('shift_jis'))
    write(F, 'UTF-16 with BOM.txt', ('UTF-16 little-endian text with a byte-order mark.\nSearch marker: txtutf16.\n\n' + para(8)).encode('utf-16'))
    write(F, 'Server.log', '\n'.join(f'2026-12-15T10:{i // 60:02d}:{i % 60:02d}.{i * 7 % 1000:03d}Z {rng.choice(["INFO ", "WARN ", "ERROR", "DEBUG"])} '
                                     f'[worker-{i % 8}] request id=req-{i:05d} path=/api/v1/items/{i * 13 % 997} took={i * 37 % 900}ms '
                                     f'{"logmarker " if i == 3 else ""}{rng.choice(SENTENCES)}' for i in range(1500)))
    write(F, 'Formatting Guide.md',
          '---\ntitle: Formatting Guide\n---\n\n# Formatting Guide\n\nSearch marker: **mdguide**.\n\n## Emphasis\n\n*Italic*, **bold**, ~~struck~~, `code`.\n\n'
          '## Lists\n\n- One\n- Two\n  - Nested\n- Three\n\n1. First\n2. Second\n\n- [x] Done task\n- [ ] Open task\n\n'
          '## Table\n\n| Format | Renderer | Notes |\n|:--|:-:|--:|\n| PDF | native | pdfium |\n| EPUB | WebView | paged |\n\n'
          '## Code\n\n```python\ndef hello(name):\n    return f"hello {name}"\n```\n\n> A quotation, with a [link](https://example.com) that must not navigate.\n\n'
          '![Remote image, must not load](https://example.com/x.png)\n\n---\n\n' + '\n\n'.join(paras(10)))
    write(F, 'Long Article.markdown', '# Long Article\n\nSearch marker: mdlong.\n\n' + '\n\n'.join(f'## Part {i + 1}\n\n' + '\n\n'.join(paras(4)) for i in range(30)))
    code = {
        'srt': '1\n00:00:01,000 --> 00:00:04,000\nHello there. (srtmarker)\n\n2\n00:00:05,000 --> 00:00:08,000\nGeneral greeting.\n',
        'vtt': 'WEBVTT\n\n00:00.000 --> 00:03.000\nFirst cue (vttmarker)\n\n00:03.500 --> 00:06.000\nSecond cue\n',
        'tex': '\\documentclass{article}\n\\begin{document}\n\\section{Intro} texmarker\n$E = mc^2$\n\\end{document}\n',
        'rst': 'Title\n=====\n\nrstmarker paragraph.\n\n.. code-block:: python\n\n   print("hi")\n',
        'org': '* Heading :orgmarker:\n** TODO Subtask\n   Some text.\n',
        'nfo': '  ____  _             _    \n / ___|| |_ __ _  ___| | __\n \\___ \\| __/ _` |/ __| |/ /\n  ___) | || (_| | (__|   < \n |____/ \\__\\__,_|\\___|_|\\_\\\n\n nfomarker\n',
        'json': json.dumps({'name': 'sample', 'marker': 'jsonmarker', 'items': [{'id': i, 'value': i * i} for i in range(40)]}, indent=2),
        'xml': '<?xml version="1.0"?>\n<catalog marker="xmlmarker">\n' + ''.join(f'  <book id="{i}"><title>Book {i}</title></book>\n' for i in range(20)) + '</catalog>\n',
        'yaml': 'marker: yamlmarker\nservices:\n  web:\n    image: nginx\n    ports: ["80:80"]\n',
        'yml': 'name: CI (ymlmarker)\non: [push]\njobs:\n  build:\n    runs-on: ubuntu-latest\n',
        'toml': '[package]\nname = "sample"\nmarker = "tomlmarker"\n\n[dependencies]\nserde = "1"\n',
        'ini': '[general]\nmarker = inimarker\ntimeout = 30\n',
        'conf': 'server {\n    listen 80;  # confmarker\n    root /var/www;\n}\n',
        'cfg': '[metadata]\nname = sample\n# cfgmarker\n',
        'env': '# envmarker - fake values only\nAPI_URL=https://example.com\nDEBUG=false\n',
        'py': 'def fib(n):\n    """pymarker"""\n    a, b = 0, 1\n    for _ in range(n):\n        a, b = b, a + b\n    return a\n',
        'js': '// jsmarker\nexport function sum(xs) {\n  return xs.reduce((a, b) => a + b, 0)\n}\n',
        'jsx': '// jsxmarker\nexport const Hello = ({ name }) => <h1>Hello {name}</h1>\n',
        'tsx': '// tsxmarker\nexport function Badge({ label }: { label: string }) {\n  return <span>{label}</span>\n}\n',
        'java': '// javamarker\npublic class Main {\n  public static void main(String[] a) { System.out.println("hi"); }\n}\n',
        'kt': '// ktmarker\nfun main() = println("hi")\n',
        'kts': '// ktsmarker\nplugins { kotlin("jvm") version "2.0.0" }\n',
        'c': '/* cmarker */\n#include <stdio.h>\nint main(void) { puts("hi"); return 0; }\n',
        'h': '/* hmarker */\n#pragma once\nint add(int a, int b);\n',
        'cpp': '// cppmarker\n#include <iostream>\nint main() { std::cout << "hi\\n"; }\n',
        'cc': '// ccmarker\nint square(int x) { return x * x; }\n',
        'hpp': '// hppmarker\ntemplate <class T> T id(T x) { return x; }\n',
        'cs': '// csmarker\nclass P { static void Main() => System.Console.WriteLine("hi"); }\n',
        'go': '// gomarker\npackage main\n\nimport "fmt"\n\nfunc main() { fmt.Println("hi") }\n',
        'rs': '// rsmarker\nfn main() {\n    println!("hi");\n}\n',
        'swift': '// swiftmarker\nprint("hi")\n',
        'rb': '# rbmarker\nputs "hi"\n',
        'php': '<?php // phpmarker\necho "hi";\n',
        'sh': '#!/bin/sh\n# shmarker\necho hi\n',
        'bash': '#!/bin/bash\n# bashmarker\nfor i in 1 2 3; do echo $i; done\n',
        'ps1': '# ps1marker\nGet-ChildItem | Where-Object Length -gt 1kb\n',
        'lua': '-- luamarker\nprint("hi")\n',
        'r': '# rmarker\nx <- c(1, 2, 3)\nmean(x)\n',
        'dart': '// dartmarker\nvoid main() => print("hi");\n',
        'scala': '// scalamarker\nobject Main extends App { println("hi") }\n',
        'css': '/* cssmarker */\nbody { margin: 0; font: 16px/1.5 serif; }\n',
        'sql': '-- sqlmarker\nSELECT id, name FROM files WHERE group_id = 1 ORDER BY name;\n',
    }
    for ext, text in code.items():
        long_line = '\n// ' + 'a very long line that should wrap or scroll sideways ' * 6 + '\n' if ext in ('js', 'py', 'java') else ''
        write(F, f'sample.{ext}', text + long_line)

    # 11 Web, mail, notebooks
    F = '11 Web mail notebooks'
    write(F, 'Article.html', '<!doctype html><html><head><meta charset="utf-8"><title>Article</title>'
                             '<style>h1{color:#c33} table{border-collapse:collapse} td,th{border:1px solid #888;padding:4px}</style></head><body>'
                             '<h1>An HTML Article</h1><p>Search marker: <b>htmlarticle</b>.</p>'
                             + ''.join(f'<h2>Section {i + 1}</h2><p>{escape(p)}</p>' for i, p in enumerate(paras(8)))
                             + '<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table></body></html>')
    write(F, 'Sanitiser check.htm', '<!doctype html><html><head><title>Sanitiser check</title>'
                                    '<script>document.body.innerHTML = "SCRIPT RAN - BUG"</script>'
                                    '<link rel="stylesheet" href="https://example.com/evil.css"></head><body>'
                                    '<h1>Sanitiser check</h1><p>Search marker: htmsanitise.</p>'
                                    '<p>If this page reads normally, scripts and handlers were removed.</p>'
                                    '<img src="x" onerror="document.body.innerHTML=\'ONERROR RAN - BUG\'" alt="broken image is fine">'
                                    '<svg/onload="document.body.innerHTML=\'SVG ONLOAD RAN - BUG\'"></svg>'
                                    '<p><a href="javascript:alert(1)">A javascript: link (must do nothing)</a></p>'
                                    '<iframe src="https://example.com"></iframe>'
                                    '<form action="https://example.com"><input value="form must not submit"><button>Submit</button></form>'
                                    '<p><img src="https://example.com/tracker.png" alt="remote image must not load"></p></body></html>')
    write(F, 'Saved Article.mhtml', mhtml('Saved Article', 'mhtmlsaved', small_png))
    write(F, 'Saved Page.mht', mhtml('Saved Page', 'mhtpage', encode(picture(300, 200, (200, 140, 40), 'MHT'), 'PNG')))
    fixture(F, 'sample.mhtml', 'Browser-made sample.mhtml')
    write(F, 'Plain Email.eml', eml_plain('Plain text email', 'emlplain'))
    write(F, 'Rich Email (inline picture).eml', eml_rich('Rich email — inline picture', 'emlrich', small_png))
    fixture(F, 'sample.eml', 'Client-made sample.eml')
    chart = picture(640, 360, (30, 30, 60), 'chart output')
    write(F, 'Analysis.ipynb', notebook('Analysis', 'nbanalysis', encode(chart, 'PNG')))
    write(F, 'Scratch.ipynb', notebook('Scratch', 'nbscratch', encode(picture(400, 300, (90, 30, 30), 'plot'), 'PNG')))
    fixture(F, 'sample.ipynb', 'Jupyter-made sample.ipynb')

    # 12 Archives
    F = '12 Archives'
    write(F, 'Project Bundle.zip', zipped({
        'README.txt': 'Project Bundle\n\nSearch marker: zipbundle.\n\n' + para(6),
        'notes/plan.md': '# Plan\n\n- one\n- two\n',
        'data/values.json': json.dumps({'a': 1, 'b': [1, 2, 3]}, indent=2),
        'data/table.csv': 'x,y\n1,2\n3,4\n',
        'images/figure.png': small_png,
        'src/app.js': 'console.log("archive js is shown as text")\n',
        'src/page.html': '<script>alert("must be escaped in the listing")</script><b>html in a zip</b>',
    }))
    write(F, 'Photo Set.zip', zipped({f'photo{i + 1}.jpg': encode(picture(1200, 800, (40 * i, 100, 200 - 30 * i), f'Photo {i + 1}'), 'JPEG', quality=80)
                                      for i in range(6)}))
    write(F, 'Book inside.fb2.zip', zipped({'Inner.fb2': fb2('Inner Book', 'Ada Stone', chapters(2, 4), 'fbinner')}))

    # 13 Should be declined
    F = '13 Should be declined'
    write(F, 'Old Word.doc', bytes.fromhex('D0CF11E0A1B11AE1') + b'\x00' * 504)
    write(F, 'Old Slides.ppt', bytes.fromhex('D0CF11E0A1B11AE1') + b'\x00' * 504)
    write(F, 'Unknown.xyz', 'not a format StackRead knows')
    write(F, 'Empty.txt', '')
    write(F, 'Broken.epub', b'PK\x03\x04 this is not really a zip')
    write(F, 'Broken.pdf', b'%PDF-1.4\n garbage without objects or xref')

    # 06 Spreadsheets (SheetJS, the library the app reads them with)
    F = '06 Spreadsheets'
    sheet_dir = os.path.join(OUT, F)
    os.makedirs(sheet_dir, exist_ok=True)
    js = r"""
const X = require('xlsx'); const path = require('path'); const dir = process.argv[1]
let zahl; try { zahl = require('xlsx/dist/xlsx.zahl.js') } catch {}
function budget() {
  const wb = X.utils.book_new()
  const rows = [['Month', 'Income', 'Rent', 'Food', 'Travel', 'Saved'], ['sheetmarker', '', '', '', '', '']]
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
  months.forEach((m, i) => rows.push([m, 3200 + i * 40, 1100, 420 + (i % 3) * 30, (i * 97) % 400, null]))
  const ws = X.utils.aoa_to_sheet(rows)
  for (let r = 3; r <= 14; r++) ws['F' + r] = { t: 'n', f: `B${r}-C${r}-D${r}-E${r}`, v: rows[r - 1][1] - rows[r - 1][2] - rows[r - 1][3] - rows[r - 1][4] }
  ws['A16'] = { t: 's', v: 'Total' }; ws['B16'] = { t: 'n', f: 'SUM(B3:B14)', v: rows.slice(2).reduce((a, r) => a + r[1], 0) }
  ws['!ref'] = 'A1:F16'; ws['!merges'] = [{ s: { r: 15, c: 2 }, e: { r: 15, c: 5 } }]
  X.utils.book_append_sheet(wb, ws, 'Budget')
  X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([['Name', 'Joined', 'Active'], ['Ana', new Date(2024, 2, 1), true], ['Ben', new Date(2025, 6, 9), false]], { cellDates: true }), 'People')
  X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([['This sheet is intentionally empty apart from this cell']]), 'Notes')
  return wb
}
function big() {
  const wb = X.utils.book_new(); const rows = [['ID', 'SKU', 'Name', 'Category', 'Qty', 'Price', 'Total', 'Region', 'Rep', 'Date', 'Status', 'Notes']]
  for (let i = 1; i <= 5000; i++) rows.push([i, 'SKU-' + (10000 + i), 'Item ' + i, ['Paper','Ink','Tools','Books'][i % 4], i % 50, (i % 97) + 0.99, (i % 50) * ((i % 97) + 0.99), ['North','South','East','West'][i % 4], 'Rep ' + (i % 12), '2026-' + String(1 + i % 12).padStart(2, '0') + '-15', i % 7 ? 'shipped' : 'pending', i === 4321 ? 'bigsheetmarker' : ''])
  X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(rows), 'Orders'); return wb
}
const out = [['Household Budget.xlsx', budget(), 'xlsx'], ['Orders (5000 rows).xlsx', big(), 'xlsx'], ['Old Format Budget.xls', budget(), 'biff8'],
  ['Macro Budget.xlsm', budget(), 'xlsm'], ['Binary Budget.xlsb', budget(), 'xlsb'], ['OpenDocument Budget.ods', budget(), 'ods']]
for (const [name, wb, bookType] of out) { X.writeFile(wb, path.join(dir, name), { bookType }); console.log('  06 Spreadsheets/' + name) }
if (zahl) { X.writeFile(budget(), path.join(dir, 'Apple Budget.numbers'), { bookType: 'numbers', numbers: zahl }); console.log('  06 Spreadsheets/Apple Budget.numbers') }
else console.log('  (skipped .numbers: SheetJS zahl payload not found)')
"""
    r = subprocess.run(['node', '-e', js, sheet_dir], cwd=ROOT, capture_output=True, text=True)
    sys.stdout.write(r.stdout)
    if r.returncode:
        sys.stderr.write(r.stderr)
        raise SystemExit('spreadsheet generation failed')
    fixture(F, 'locked.xlsx', 'Locked Excel - password secret.xlsx')
    write(F, 'Reading List.csv', 'title,author,year,pages,marker\n' + '\n'.join(
        f'"Book {i}, Volume {i % 3 + 1}",Author {i},{1950 + i},{100 + i * 7},{"csvmarker" if i == 5 else ""}' for i in range(1, 80)))
    write(F, 'Semicolon Europe.csv', 'Stadt;Einwohner;Fläche\nBerlin;3.645.000;891,8\nHamburg;1.841.000;755,2\nMünchen;1.472.000;310,4\n')
    write(F, 'Lab Results.tsv', 'sample\tph\ttemp\tnote\n' + '\n'.join(f'S{i:03d}\t{6 + i % 20 / 10:.1f}\t{18 + i % 9}\t{"tsvmarker" if i == 9 else ""}' for i in range(1, 60)))

    total = 0
    for folder, name, size in made:
        total += size
    for folder in sorted({f for f, _, _ in made} | {F}):
        files = sorted(os.listdir(os.path.join(OUT, folder)))
        print(f'{folder}: {len(files)} files')
    count = sum(len(fs) for _, _, fs in os.walk(OUT))
    size = sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk(OUT) for f in fs)
    print(f'\n{count} files, {size / 1e6:.1f} MB in {OUT}')


if __name__ == '__main__':
    main()
