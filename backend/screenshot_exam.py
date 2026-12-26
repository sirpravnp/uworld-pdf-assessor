"""
Read exams saved as screenshots of the NBME testing window, one item per page,
with computer-read (OCR) text behind the picture.

The general parser cannot follow these: item numbers lose their periods, answer
buttons turn into stray characters, and the window's own controls are mixed in.
Here the position of each line on the page says what it is.
"""
from __future__ import annotations

import re
import statistics
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import fitz  # PyMuPDF

from .models import ChoiceItem, ImageAsset, Question, QuestionAudit, TableBlock

OCR_WARNING = (
    "This PDF is made of screenshots, so its text was read by a computer and can contain "
    "misread words or numbers. Use Source PDF to check anything that looks odd."
)

GARBLED_WARNING = "Some numbers or words on this page were misread; check the source PDF page."

RE_ITEM = re.compile(r"\bItem\s+(\d{1,3})\s+of\s+(\d{1,3})\b", re.IGNORECASE)
RE_HEADER = re.compile(r"\bItem\s+\d+\s+of\s+\d+|Time Remaining|\d+\s*hr\s+\d+\s*min|^\W*\w?\W*Mark\s*$", re.IGNORECASE)
RE_FOOTER = re.compile(r"^\s*(?:Lab Values|Calculator|Review|Help|Pause|Previous|Next)\b")
# The button before a letter is read as "9", "©", "fi>", "( j" and so on
RE_CHOICE = re.compile(r"(?<![A-Za-z0-9])([A-Z0])\s?[)>](?:\s+|$)")
ROUND_LETTERS = "0DOQ"  # easily mistaken for one another


@dataclass
class Line:
    x0: float
    y0: float
    x1: float
    y1: float
    text: str

    @property
    def cy(self) -> float:
        return (self.y0 + self.y1) / 2


def _choice_readings(text: str) -> List[Tuple[str, str]]:
    """Every (letter, choice text) a line could start with: "S> A) Aspirin" gives S and A."""
    return [(m.group(1), text[m.end() :].strip()) for m in RE_CHOICE.finditer(text) if m.start() <= 5]


@dataclass
class Choice:
    label: str
    line: Line
    parts: List[str] = field(default_factory=list)
    cells: List[Line] = field(default_factory=list)  # a choice laid out as table columns


def _page_lines(page: fitz.Page) -> List[Line]:
    lines = []
    for block in page.get_text("dict", flags=fitz.TEXT_PRESERVE_WHITESPACE)["blocks"]:
        for line in block.get("lines", []):
            text = "".join(s["text"] for s in line["spans"]).strip()
            if text:
                lines.append(Line(*line["bbox"], text))
    return lines


def _is_noise(text: str) -> bool:
    return len(re.findall(r"[A-Za-z0-9]", text)) < 2


def _rows(lines: List[Line], tolerance: float) -> List[List[Line]]:
    rows: List[List[Line]] = []
    for line in sorted(lines, key=lambda l: l.cy):
        if rows and abs(line.cy - statistics.mean(l.cy for l in rows[-1])) <= tolerance:
            rows[-1].append(line)
        else:
            rows.append([line])
    return [sorted(row, key=lambda l: l.x0) for row in rows]


# --- Repairing computer-read text ---

# Signs that a number or word was misread in a way that cannot be repaired safely
RE_GARBLED = re.compile(r"[<>*~|]|\d \d|\d[A-Z] C\b|INR \d|\blO|\)\d|\(INR=\d$")

UNITS = r"(?:°|mg/|g/|mEq/|U/|µ|mm\b|cm\b|kg\b|sec\b|L/|%)"
SENTENCE_STARTS = (
    "She|He|His|Her|The|There|Which|This|These|It|On|In|At|An|After|Before|During|Following|Examination|"
    "Laboratory|Abdominal|Cardiac|Cardiopulmonary|Physical|Vital|Serum|Urine|Urinalysis|Pulse|Breath|Heart|"
    "Arterial|Results|Neurologic|Pelvic|Rectal|Current|Medications|Treatment|Temperature|Oxygen|Crackles|"
    "X-ray|X-rays|Echocardiography|Babinski|Bowel|Fundal|Visual|Motor|Muscle|Mammography|Gram|Leukocyte|"
    "Upper|Funduscopic|Peripheral|Capillary|Surgical|Internal|Ten|Two|Another|Both|No|As"
)
# "A" also ends phrases such as "vitamin A" or "hepatitis A"
RE_MISSING_PERIOD = re.compile(
    rf"(?<=[a-z0-9)%°CFL])(?<!vitamin)(?<!hepatitis)(?<!type)(?<!group)(?<!Type)(?<!Group) (?=(?:{SENTENCE_STARTS})\b|A (?:[a-z]|[A-Z]{{2}}))"
)


def _repair(text: str) -> str:
    text = re.sub(r"\s+", " ", text).strip()
    text = re.sub(rf"(?<![\d./])(\d{{1,3}}) (\d{{1,2}})(?=\s?{UNITS})", r"\1.\2", text)  # "37 2°C"
    text = re.sub(r"(?<![\d./])(\d{1,2}) (\d)(?=-(?:kg|cm|mm|g)\b)", r"\1.\2", text)  # "4 5-kg"
    text = re.sub(r"\b(\d{1,3})[. ](\d{3})(?=/mm)", r"\1,\2", text)  # "14 000/mm3"
    text = re.sub(r"\bpH(\s+(?:is|of)\s+|\s+)([67]) ?(\d{2})\b", r"pH\g<1>\2.\3", text)  # "pH 726"
    text = re.sub(r"(?<=\w)['’]\?", "?", text)
    text = text.replace("appropnate", "appropriate")
    return RE_MISSING_PERIOD.sub(". ", text)


def _repair_lab(label: str, value: str) -> Tuple[str, str]:
    label, value = _repair(label), _repair(value)
    if re.fullmatch(r"Na\W+", label):
        label = "Na⁺"
    elif re.fullmatch(r"K\W+", label):
        label = "K⁺"
    elif re.fullmatch(r"[Cc]\s?[li1]\W+", label):
        label = "Cl⁻"
    elif re.fullmatch(r"HC[O0][3j]\W*", label):
        label = "HCO₃⁻"
    elif label == "pH":
        value = re.sub(r"^([67]) ?(\d{2})$", r"\1.\2", value)
    return label, value


# --- Page layout ---


def _find_choices(lines: List[Line], page_width: float) -> List[Choice]:
    """Find the answer choices, reading down each column in turn."""
    found = [(line, readings) for line in lines if (readings := _choice_readings(line.text))]
    columns: List[List[Tuple[Line, List[Tuple[str, str]]]]] = []
    for item in sorted(found, key=lambda f: f[0].x0):
        if columns and item[0].x0 - columns[-1][0][0].x0 < page_width * 0.08:
            columns[-1].append(item)
        else:
            columns.append([item])

    choices: List[Choice] = []
    for line, readings in (item for col in columns for item in sorted(col, key=lambda f: f[0].cy)):
        expected = chr(ord(choices[-1].label) + 1) if choices else "A"

        def fit(reading: Tuple[str, str]) -> int:
            letter = reading[0]
            if letter == expected:
                return 0
            if letter in ROUND_LETTERS and expected in ROUND_LETTERS:
                return 1
            # A choice or two may be unreadable
            return 2 if choices and expected < letter <= chr(ord(expected) + 2) else 3

        letter, text = min(readings, key=fit)
        if fit((letter, text)) == 3:
            continue
        label = letter if fit((letter, text)) == 2 else expected
        choices.append(Choice(label, line, [text] if text else []))
    return choices


def _attach_choice_text(choices: List[Choice], lines: List[Line], page_width: float, tolerance: float) -> None:
    """Add text that was split from its letter: table cells, or the rest of a wrapped choice."""
    own = {id(c.line) for c in choices}
    top = min(c.line.cy for c in choices) - tolerance
    for line in sorted(lines, key=lambda l: (l.cy, l.x0)):
        if id(line) in own or line.cy < top or _is_noise(line.text):
            continue
        column = [c for c in choices if c.line.x0 <= line.x0 + 2]
        same_row = [c for c in column if abs(c.line.cy - line.cy) <= tolerance and c.line.x1 <= line.x0 + 4]
        if same_row:
            choice = max(same_row, key=lambda c: c.line.x0)
            if not choice.parts and line.x0 < page_width * 0.9:
                choice.cells.append(line)
            continue
        above = [c for c in column if 0 < line.y0 - c.line.y0 <= (c.line.y1 - c.line.y0) * 2.2]
        if above and line.x0 - max(c.line.x0 for c in above) < page_width * 0.08:
            max(above, key=lambda c: (c.line.x0, c.line.y0)).parts.append(line.text)


def _label_columns(choices: List[Choice], rows: List[List[Line]]) -> int:
    """Turn choices laid out as a table into "Heading: value; ..." text. Returns heading rows used."""
    for c in choices:
        c.cells.sort(key=lambda cell: cell.x0)
    widths = Counter(len(c.cells) for c in choices)
    count = widths.most_common(1)[0][0]
    if count < 2:
        for c in choices:
            c.parts.extend(cell.text for cell in c.cells)
        return 0

    centres = [statistics.mean((c.cells[i].x0 + c.cells[i].x1) / 2 for c in choices if len(c.cells) == count) for i in range(count)]
    headings: List[List[str]] = [[] for _ in centres]
    used = 0
    for row in reversed(rows):
        if row[0].x0 < choices[0].line.x1:  # back to the question text
            break
        for line in reversed(row):
            centre = (line.x0 + line.x1) / 2
            nearest = min(range(count), key=lambda i: abs(centres[i] - centre))
            headings[nearest].insert(0, line.text)
        used += 1
    names = [_repair(" ".join(h)) for h in headings]
    for c in choices:
        c.parts = ["; ".join(f"{n}: {cell.text}" if n else cell.text for n, cell in zip(names, c.cells))]
    return used


def _build_stem(rows: List[List[Line]], number: int, page_width: float) -> Tuple[str, List[TableBlock]]:
    paragraphs: List[str] = []
    tables: List[TableBlock] = []
    prose: List[str] = []
    labs: List[Tuple[str, str]] = []

    def flush() -> None:
        if prose:
            paragraphs.append(_repair(" ".join(prose)))
            prose.clear()
        if labs:
            table = TableBlock(id=f"tbl_{number}{len(tables)}", rows=[list(_repair_lab(*lab)) for lab in labs])
            tables.append(table)
            paragraphs.append(f"[[TABLE_{table.id}]]")
            labs.clear()

    for row in rows:
        if row[0].x0 < page_width * 0.07:
            if labs:
                flush()
            prose.extend(line.text for i, line in enumerate(row) if i == 0 or not _is_noise(line.text))
        elif not _is_noise("".join(line.text for line in row)):
            if prose:
                flush()
            labs.append((row[0].text, " ".join(line.text for line in row[1:])))
    flush()

    if paragraphs:
        paragraphs[0] = re.sub(rf"^{number}\s*[.,]?\s+", "", paragraphs[0])
    return "\n\n".join(paragraphs), tables


def _crop_baked_in_figure(page: fitz.Page, prose: List[Line], top: float, bottom: float) -> Optional[Tuple[fitz.Rect, fitz.Pixmap]]:
    """Cut out a figure that is part of the screenshot itself, to the right of the text."""
    from PIL import Image, ImageOps

    left = max(line.x1 for line in prose) + 4
    clip = fitz.Rect(left, top, page.rect.width * 0.978, bottom)  # stops before the scroll bar
    if clip.width < 45:
        return None
    pix = page.get_pixmap(clip=clip, dpi=72, alpha=False)
    grey = Image.frombytes("RGB", (pix.width, pix.height), pix.samples).convert("L")
    box = ImageOps.invert(grey).point(lambda v: 255 if v > 24 else 0).getbbox()
    if not box or box[2] - box[0] < 45 or box[3] - box[1] < 45:
        return None
    rect = fitz.Rect(left + box[0] - 2, top + box[1] - 2, left + box[2] + 2, top + box[3] + 2) & clip
    return rect, page.get_pixmap(clip=rect, dpi=220, alpha=False)


def _item_numbers(pages: List[List[Line]]) -> Optional[List[int]]:
    """Item number of every page, or None when this is not a screenshot exam."""
    seen = [next((int(m.group(1)) for line in lines if (m := RE_ITEM.search(line.text))), None) for lines in pages]
    timers = sum(any("Time Remaining" in line.text for line in lines) for lines in pages)
    if not pages or min(sum(n is not None for n in seen), timers) < max(1, len(pages) * 0.6):
        return None
    # A few headers are unreadable: take the number from the page's position instead
    offset = Counter(n - i for i, n in enumerate(seen) if n is not None).most_common(1)[0][0]
    return [n if n is not None else i + offset for i, n in enumerate(seen)]


def read_screenshot_exam(
    pdf_path: Path,
    figures: Dict[int, List[ImageAsset]],
    figures_dir: Path,
    figures_url: str,
) -> Optional[List[Question]]:
    """Return the exam's questions, or None when the PDF is not a screenshot exam."""
    doc = fitz.open(str(pdf_path))
    try:
        pages = [_page_lines(page) for page in doc]
        numbers = _item_numbers(pages)
        if numbers is None:
            return None

        def edges(lines: List[Line], h: float) -> Tuple[Optional[float], Optional[float]]:
            head = [l.y1 for l in lines if l.cy < h * 0.3 and RE_HEADER.search(l.text)]
            foot = [l.y0 for l in lines if l.cy > h * 0.7 and RE_FOOTER.search(l.text)]
            return (max(head) / h if head else None), (min(foot) / h if foot else None)

        found = [edges(lines, page.rect.height) for lines, page in zip(pages, doc)]
        head = statistics.median(t for t, _ in found if t is not None)
        foot = statistics.median([b for _, b in found if b is not None] or [1.0])

        questions: List[Question] = []
        for page, lines, number in zip(doc, pages, numbers):
            w, h = page.rect.width, page.rect.height
            # Icons above the button labels are read as stray letters, hence the margin
            top, bottom = head * h, (foot - 0.045) * h
            body = [l for l in lines if top <= l.cy <= bottom and not RE_HEADER.search(l.text)]
            height = statistics.median([l.y1 - l.y0 for l in body] or [8.0])
            tolerance = height * 0.4

            choices = _find_choices(body, w)
            first = min((c.line.cy for c in choices), default=bottom) - tolerance
            stem_rows = _rows([l for l in body if l.cy < first], tolerance)
            if choices:
                _attach_choice_text(choices, body, w, tolerance)
                used = _label_columns(choices, stem_rows)
                stem_rows = stem_rows[: len(stem_rows) - used]
            stem, tables = _build_stem(stem_rows, number, w)

            images = list(figures.get(page.number + 1, []))
            prose = [row[0] for row in stem_rows if row[0].x0 < w * 0.07]
            if not images and prose and re.search(r"\b(?:is|are|as) shown\b", stem):
                crop = _crop_baked_in_figure(page, prose, top, bottom)
                if crop:
                    name = f"screenshot_p{page.number + 1}.png"
                    crop[1].save(str(figures_dir / name))
                    images.append(
                        ImageAsset(
                            id=f"img_s{page.number + 1}",
                            url=f"{figures_url}/{name}",
                            page=page.number + 1,
                            width=crop[1].width,
                            height=crop[1].height,
                        )
                    )

            warnings = []
            labels = [c.label for c in choices]
            if len(choices) < 2 or labels != [chr(65 + i) for i in range(len(labels))] or not all(c.parts for c in choices):
                warnings.append("Some answer choices could not be read; check the source PDF page.")
            readable = [stem, *(cell for t in tables for r in t.rows for cell in r), *(" ".join(c.parts) for c in choices)]
            if any(RE_GARBLED.search(text) for text in readable):
                warnings.append(GARBLED_WARNING)
            questions.append(
                Question(
                    id=f"q_{number}_p{page.number + 1}",
                    number=number,
                    stem=stem,
                    choices=[ChoiceItem(label=c.label, text=_repair(" ".join(c.parts))) for c in choices],
                    tables=tables,
                    images=images,
                    source_pages=[page.number + 1],
                    raw_source_text="\n".join(l.text for l in body),
                    audit=QuestionAudit(method="screenshot", warnings=warnings),
                )
            )
        return questions
    finally:
        doc.close()
