"""
Turn a Word answer document (.docx) into a PDF so it is read like any other.
Figures are left out because answer documents only supply text.

Word stores list labels ("1.", "A.") as formatting rather than text, so they are
worked out here; without them answers could not be matched to questions.
"""
from __future__ import annotations

import html
import re
import zipfile
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from xml.etree import ElementTree as ET

import fitz  # PyMuPDF

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
M = "{http://schemas.openxmlformats.org/officeDocument/2006/math}"
MC = "{http://schemas.openxmlformats.org/markup-compatibility/2006}"

PAGE = fitz.Rect(0, 0, 612, 792)
CONTENT = fitz.Rect(54, 56, 558, 736)

CSS = """
body { font-family: sans-serif; font-size: 11px; line-height: 1.3; }
p { margin: 0 0 6px 0; }
table { border-collapse: collapse; margin: 4px 0 10px 0; }
.w { white-space: nowrap; }
td { border: 1px solid black; padding: 3px 6px; }
"""

# Flattening "10<sup>3</sup>" to "103" would change its meaning
SUPERSCRIPT = str.maketrans("0123456789+-", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻")
SUBSCRIPT = str.maketrans("0123456789+-", "₀₁₂₃₄₅₆₇₈₉₊₋")


def ensure_pdf(path: Path, work_dir: Path) -> Path:
    """Return a PDF for `path`, converting it first when it is a Word document."""
    with open(path, "rb") as f:
        magic = f.read(8)
    if magic.startswith(b"\xd0\xcf\x11\xe0"):
        raise ValueError("This is an older Word file (.doc) or is password-protected. Save it as an unprotected .docx or PDF and try again.")
    if not magic.startswith(b"PK"):
        return path
    work_dir.mkdir(parents=True, exist_ok=True)
    out = work_dir / f"{path.stem}.converted.pdf"
    try:
        with zipfile.ZipFile(path) as zf:
            _DocxReader(zf).write_pdf(out)
    except (KeyError, zipfile.BadZipFile, ET.ParseError) as exc:
        raise ValueError("This file could not be read as a Word document. Save it again as .docx or PDF and retry.") from exc
    return out


def _val(el: Optional[ET.Element], default: Optional[str] = None) -> Optional[str]:
    return default if el is None else el.get(f"{W}val", default)


def _is_on(el: Optional[ET.Element]) -> bool:
    return el is not None and el.get(f"{W}val", "true") not in ("0", "false", "none")


def _format_number(n: int, fmt: str) -> str:
    if fmt in ("upperLetter", "lowerLetter"):
        text = chr(65 + (n - 1) % 26) * ((n - 1) // 26 + 1)
        return text if fmt == "upperLetter" else text.lower()
    if fmt in ("upperRoman", "lowerRoman"):
        text = ""
        for value, digits in zip(
            (1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1),
            ("M", "CM", "D", "CD", "C", "XC", "L", "XL", "X", "IX", "V", "IV", "I"),
        ):
            text += digits * (n // value)
            n %= value
        return text if fmt == "upperRoman" else text.lower()
    if fmt == "decimalZero":
        return f"{n:02d}"
    return str(n)


def _keep_words_whole(markup: str) -> str:
    """
    Stop lines from wrapping inside "mEq/L" or "62-year-old". The extractor joins
    wrapped lines with a space, which would turn them into "mEq/ L".
    """
    return "".join(
        part if part.startswith("<") else re.sub(r"[^\s\xa0]*[/\-–—][^\s\xa0]*", _no_wrap, part)
        for part in re.split(r"(<[^>]+>)", markup)
    )


def _no_wrap(m: re.Match) -> str:
    # Very long tokens (web addresses) must still be able to wrap
    return f'<span class="w">{m.group(0)}</span>' if len(m.group(0)) <= 40 else m.group(0)


class _Numbering:
    """Works out the visible label of each list paragraph."""

    def __init__(self, numbering: Optional[ET.Element], styles: Optional[ET.Element]):
        self.levels: Dict[str, Dict[int, Tuple[int, str, str]]] = {}  # abstract id -> level -> (start, format, text)
        self.nums: Dict[str, Tuple[str, Dict[int, int]]] = {}  # num id -> (abstract id, start overrides)
        self.style_levels: Dict[Tuple[str, str], int] = {}
        self.counters: Dict[str, Dict[int, int]] = {}
        self.started: set = set()
        self.styles = {s.get(f"{W}styleId"): s for s in styles.iter(f"{W}style")} if styles is not None else {}
        self.default_style = next((k for k, s in self.styles.items() if s.get(f"{W}type") == "paragraph" and s.get(f"{W}default") in ("1", "true")), None)
        if numbering is None:
            return
        links: Dict[str, str] = {}
        style_owner: Dict[str, str] = {}
        for abstract in numbering.findall(f"{W}abstractNum"):
            aid = abstract.get(f"{W}abstractNumId")
            self.levels[aid] = {}
            for lvl in abstract.findall(f"{W}lvl"):
                self._read_level(aid, lvl)
            if (link := _val(abstract.find(f"{W}numStyleLink"))) is not None:
                links[aid] = link
            if (owned := _val(abstract.find(f"{W}styleLink"))) is not None:
                style_owner[owned] = aid
        for num in numbering.findall(f"{W}num"):
            nid, aid = num.get(f"{W}numId"), _val(num.find(f"{W}abstractNumId"))
            aid = style_owner.get(links.get(aid, ""), aid)
            starts: Dict[int, int] = {}
            for override in num.findall(f"{W}lvlOverride"):
                level = int(override.get(f"{W}ilvl", "0"))
                if (lvl := override.find(f"{W}lvl")) is not None:
                    # A redefined level makes this list its own definition
                    own = f"num-{nid}"
                    if aid != own:
                        self.levels[own] = dict(self.levels.get(aid, {}))
                        aid = own
                    self._read_level(own, lvl)
                if (start := _val(override.find(f"{W}startOverride"))) is not None:
                    starts[level] = int(start)
            self.nums[nid] = (aid, starts)

    def _read_level(self, aid: str, lvl: ET.Element) -> None:
        level = int(lvl.get(f"{W}ilvl", "0"))
        self.levels[aid][level] = (
            int(_val(lvl.find(f"{W}start"), "1")),
            _val(lvl.find(f"{W}numFmt"), "decimal"),
            _val(lvl.find(f"{W}lvlText"), ""),
        )
        if (style := _val(lvl.find(f"{W}pStyle"))) is not None:
            self.style_levels[(aid, style)] = level

    def _list_of(self, p: ET.Element) -> Tuple[Optional[str], int]:
        ppr = p.find(f"{W}pPr")
        num_id = level = None
        source, seen = ppr, set()
        style = _val(ppr.find(f"{W}pStyle")) if ppr is not None else None
        style = first_style = style or self.default_style
        # Direct formatting first, then the paragraph's style and the styles it is based on
        while True:
            num_pr = source.find(f"{W}numPr") if source is not None else None
            if num_pr is not None:
                num_id = num_id or _val(num_pr.find(f"{W}numId"))
                level = level if level is not None else _val(num_pr.find(f"{W}ilvl"))
            if num_id or not style or style in seen or style not in self.styles:
                break
            seen.add(style)
            node = self.styles[style]
            source, style = node.find(f"{W}pPr"), _val(node.find(f"{W}basedOn"))
        if level is None and num_id in self.nums:
            level = self.style_levels.get((self.nums[num_id][0], first_style), 0)
        return num_id, int(level or 0)

    def label(self, p: ET.Element) -> str:
        num_id, level = self._list_of(p)
        if num_id not in self.nums:  # includes "0", which switches numbering off
            return ""
        aid, overrides = self.nums[num_id]
        levels = self.levels.get(aid, {})
        if level not in levels:
            return ""
        counts = self.counters.setdefault(aid, {})
        if num_id not in self.started:
            self.started.add(num_id)
            for lvl, start in overrides.items():
                counts[lvl] = start - 1
        start, fmt, text = levels[level]
        counts[level] = counts.get(level, start - 1) + 1
        for deeper in [lvl for lvl in counts if lvl > level]:
            del counts[deeper]
        if fmt == "bullet":
            return "•"
        if fmt == "none":
            return re.sub(r"%\d", "", text)

        def number(m: re.Match) -> str:
            lvl = int(m.group(1)) - 1
            lvl_start, lvl_fmt, _ = levels.get(lvl, (1, "decimal", ""))
            return _format_number(counts.get(lvl, lvl_start), lvl_fmt)

        return re.sub(r"%(\d)", number, text)


class _DocxReader:
    def __init__(self, zf: zipfile.ZipFile):
        self.zf = zf
        self.names = set(zf.namelist())
        self.numbering = _Numbering(self._part("word/numbering.xml"), self._part("word/styles.xml"))

    def _part(self, name: str) -> Optional[ET.Element]:
        return ET.fromstring(self.zf.read(name)) if name in self.names else None

    def write_pdf(self, out: Path) -> None:
        body = ET.fromstring(self.zf.read("word/document.xml")).find(f"{W}body")
        story = fitz.Story("<body>" + "".join(self._blocks(body)) + "</body>", user_css=CSS)
        writer = fitz.DocumentWriter(str(out))
        more = True
        while more:
            device = writer.begin_page(PAGE)
            more, _ = story.place(CONTENT)
            story.draw(device)
            writer.end_page()
        writer.close()

    # --- Blocks ---
    def _blocks(self, parent: ET.Element) -> List[str]:
        out: List[str] = []
        for el in parent:
            if el.tag == f"{W}p":
                out.append(self._paragraph(el))
            elif el.tag == f"{W}tbl":
                out.append(self._table(el))
            elif el.tag in (f"{W}sdt", f"{W}sdtContent", f"{W}ins", f"{W}customXml"):
                out.extend(self._blocks(el))
        return out

    def _paragraph(self, p: ET.Element) -> str:
        extra: List[str] = []  # text boxes go below the text they are anchored to
        text = self._inline(p, extra)
        label = self.numbering.label(p) if text.strip() or extra else ""
        content = _keep_words_whole(f"{html.escape(label)} {text}" if label else text)
        return (f"<p>{content}</p>" if content.strip() else "") + "".join(extra)

    def _table(self, tbl: ET.Element) -> str:
        rows = []
        for tr in self._children(tbl, "tr"):
            cells = []
            for tc in self._children(tr, "tc"):
                pr = tc.find(f"{W}tcPr")
                span = int(_val(pr.find(f"{W}gridSpan"), "1")) if pr is not None else 1
                cells.append((span, "".join(self._blocks(tc))))
            rows.append(cells)
        if all(len(cells) <= 1 for cells in rows):
            # A one-column table is a box around ordinary text
            return "".join(content for cells in rows for _, content in cells)
        return (
            "<table>"
            + "".join(
                "<tr>" + "".join(f'<td colspan="{span}">{content or "&#160;"}</td>' for span, content in cells) + "</tr>"
                for cells in rows
            )
            + "</table>"
        )

    def _children(self, parent: ET.Element, name: str) -> List[ET.Element]:
        found: List[ET.Element] = []
        for el in parent:
            if el.tag == f"{W}{name}":
                found.append(el)
            elif el.tag in (f"{W}sdt", f"{W}sdtContent", f"{W}ins", f"{W}customXml"):
                found.extend(self._children(el, name))
        return found

    # --- Text ---
    def _inline(self, parent: ET.Element, extra: List[str]) -> str:
        out: List[str] = []
        for el in parent:
            tag = el.tag
            if tag == f"{W}r":
                out.append(self._run(el, extra))
            elif tag == f"{M}t":
                out.append(html.escape(el.text or ""))
            elif tag == f"{MC}AlternateContent":
                # Choice and Fallback hold the same content twice
                out.append(self._inline(el.find(f"{MC}Choice") if el.find(f"{MC}Choice") is not None else el, extra))
            elif tag not in (f"{W}del", f"{W}moveFrom", f"{W}pPr"):
                out.append(self._inline(el, extra))
        return "".join(out)

    def _run(self, run: ET.Element, extra: List[str]) -> str:
        props = run.find(f"{W}rPr")
        align = None
        if props is not None:
            if _is_on(props.find(f"{W}vanish")):
                return ""
            align = _val(props.find(f"{W}vertAlign"))
        out: List[str] = []
        for el in run:
            tag = el.tag
            if tag == f"{W}t":
                text = el.text or ""
                if align in ("superscript", "subscript") and re.fullmatch(r"[\d+\-−\s]+", text):
                    text = text.replace("−", "-").translate(SUPERSCRIPT if align == "superscript" else SUBSCRIPT)
                out.append(html.escape(text))
            elif tag == f"{W}tab":
                out.append("&#160;&#160; ")
            elif tag in (f"{W}br", f"{W}cr"):
                out.append("<br/>" if el.get(f"{W}type") in (None, "textWrapping") else "")
            elif tag == f"{W}noBreakHyphen":
                out.append("-")
            elif tag == f"{W}sym":
                out.append(self._symbol(el))
            elif tag == f"{MC}AlternateContent":
                choice = el.find(f"{MC}Choice")
                for child in choice if choice is not None else el:
                    self._text_box(child, extra)
            elif tag in (f"{W}drawing", f"{W}pict", f"{W}object"):
                self._text_box(el, extra)
        return "".join(out)

    @staticmethod
    def _symbol(el: ET.Element) -> str:
        code = int(el.get(f"{W}char", "0"), 16)
        if el.get(f"{W}font") == "Symbol":
            # Letters in the Symbol font are Greek; these are the ones used in medicine
            known = {0x61: "α", 0x62: "β", 0x67: "γ", 0x64: "δ", 0x44: "Δ", 0x6D: "µ", 0xB0: "°", 0xB1: "±", 0xB3: "≥", 0xA3: "≤", 0xAE: "→", 0xAD: "↑", 0xAF: "↓", 0xB4: "×"}
            return known.get(code & 0xFF, "\ufffd")
        return "\ufffd" if 0xE000 <= code <= 0xF8FF or not code else html.escape(chr(code))

    def _text_box(self, el: ET.Element, extra: List[str]) -> None:
        box = next(el.iter(f"{W}txbxContent"), None)
        if box is not None:
            extra.extend(self._blocks(box))
