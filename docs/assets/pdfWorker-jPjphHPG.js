(function(){"use strict";var p=`# UWorld-style PDF Assessment Backend
`,_=`from __future__ import annotations

from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class ChoiceItem(BaseModel):
    label: str  # "A", "B", "C", ...
    text: str


class TableBlock(BaseModel):
    id: str
    headers: List[str] = Field(default_factory=list)
    rows: List[List[str]] = Field(default_factory=list)


class ImageAsset(BaseModel):
    id: str
    url: str
    page: int
    width: int
    height: int
    caption: Optional[str] = None


class QuestionAudit(BaseModel):
    verbatim_score: float = 100.0
    method: str = "native"  # "native" | "ai_vision"
    warnings: List[str] = Field(default_factory=list)


class Question(BaseModel):
    id: str
    number: int
    stem: str
    choices: List[ChoiceItem] = Field(default_factory=list)
    correct_answer: Optional[str] = None
    explanation: str = ""
    tables: List[TableBlock] = Field(default_factory=list)
    images: List[ImageAsset] = Field(default_factory=list)
    source_pages: List[int] = Field(default_factory=list)
    raw_source_text: str = ""
    audit: QuestionAudit = Field(default_factory=QuestionAudit)


class AssessmentMeta(BaseModel):
    id: str
    title: str
    filename: str
    created_at: str
    page_count: int
    question_count: int
    image_count: int
    extraction_method: str
    avg_verbatim_score: float
    is_scanned: bool = False
    warnings: List[str] = Field(default_factory=list)


class Assessment(AssessmentMeta):
    page_images: List[str] = Field(default_factory=list)
    questions: List[Question] = Field(default_factory=list)


class AttemptState(BaseModel):
    id: str
    assessment_id: str
    mode: str = "tutor"  # "tutor" | "timed" | "untimed"
    time_limit_seconds: int = 0
    elapsed_seconds: int = 0
    current_index: int = 0
    status: str = "in_progress"  # "in_progress" | "completed"
    question_order: List[str] = Field(default_factory=list)
    answers: Dict[str, str] = Field(default_factory=dict)  # question_id -> choice label
    submitted: Dict[str, bool] = Field(default_factory=dict)  # question_id -> bool (tutor mode)
    strikethroughs: Dict[str, List[str]] = Field(default_factory=dict)  # question_id -> [labels]
    flagged: Dict[str, bool] = Field(default_factory=dict)  # question_id -> bool
    notes: Dict[str, str] = Field(default_factory=dict)  # question_id -> note text
    highlights: Dict[str, List[str]] = Field(default_factory=dict)  # question_id -> highlighted substrings
    question_times: Dict[str, int] = Field(default_factory=dict)  # question_id -> seconds spent
    created_at: str = ""
    updated_at: str = ""


class CreateAttemptRequest(BaseModel):
    mode: str = "tutor"  # "tutor" | "timed" | "untimed"
    time_limit_minutes: Optional[int] = None
    randomize: bool = False


class UpdateAttemptRequest(BaseModel):
    elapsed_seconds: Optional[int] = None
    current_index: Optional[int] = None
    status: Optional[str] = None
    answers: Optional[Dict[str, str]] = None
    submitted: Optional[Dict[str, bool]] = None
    strikethroughs: Optional[Dict[str, List[str]]] = None
    flagged: Optional[Dict[str, bool]] = None
    notes: Optional[Dict[str, str]] = None
    highlights: Optional[Dict[str, List[str]]] = None
    question_times: Optional[Dict[str, int]] = None


class UpdateQuestionRequest(BaseModel):
    stem: Optional[str] = None
    choices: Optional[List[ChoiceItem]] = None
    correct_answer: Optional[str] = None
    explanation: Optional[str] = None
`,c=`from __future__ import annotations

import base64
import json
import os
import re
import uuid
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import fitz  # PyMuPDF
import httpx
import pdfplumber

from .models import (
    Assessment,
    ChoiceItem,
    ImageAsset,
    Question,
    QuestionAudit,
    TableBlock,
)

# Normalize ONLY typographic ligatures; never alter numbers, units, or medical symbols.
LIGATURE_MAP = {
    "\\ufb00": "ff",
    "\\ufb01": "fi",
    "\\ufb02": "fl",
    "\\ufb03": "ffi",
    "\\ufb04": "ffl",
    "\\ufb05": "st",
    "\\ufb06": "st",
    "\\u00a0": " ",  # non-breaking space -> standard space
}


def normalize_ligatures(text: str) -> str:
    for k, v in LIGATURE_MAP.items():
        if k in text:
            text = text.replace(k, v)
    return text


def _rect_intersects(a: Tuple[float, float, float, float], b: Tuple[float, float, float, float], pad: float = 2.0) -> bool:
    return not (
        a[2] < b[0] - pad
        or a[0] > b[2] + pad
        or a[3] < b[1] - pad
        or a[1] > b[3] + pad
    )


def _rect_center_inside(inner: Tuple[float, float, float, float], outer: Tuple[float, float, float, float], pad: float = 4.0) -> bool:
    cx = (inner[0] + inner[2]) / 2.0
    cy = (inner[1] + inner[3]) / 2.0
    return (outer[0] - pad) <= cx <= (outer[2] + pad) and (outer[1] - pad) <= cy <= (outer[3] + pad)


@dataclass
class FlowItem:
    kind: str  # "text" | "table" | "image"
    page: int
    bbox: Tuple[float, float, float, float]
    text: str = ""
    table: Optional[TableBlock] = None
    image: Optional[ImageAsset] = None


def _is_page_number_noise(text: str, bbox: Tuple[float, float, float, float], page_height: float) -> bool:
    stripped = text.strip()
    if not stripped:
        return True
    in_margin = bbox[1] < page_height * 0.06 or bbox[3] > page_height * 0.94
    if not in_margin:
        return False
    if re.fullmatch(r"(?:page\\s*)?\\d{1,4}(?:\\s*(?:of|/)\\s*\\d{1,4})?", stripped, re.IGNORECASE):
        return True
    if re.fullmatch(r"[-–—]\\s*\\d{1,4}\\s*[-–—]", stripped):
        return True
    return False


def _sort_reading_order(items: List[FlowItem], page_width: float) -> List[FlowItem]:
    """Sort blocks in accurate reading order for both 1-column and 2-column exam PDFs."""
    if len(items) <= 2:
        return sorted(items, key=lambda it: (round(it.bbox[1], 1), round(it.bbox[0], 1)))

    mid = page_width * 0.5
    left_only = [it for it in items if it.bbox[2] <= mid + page_width * 0.03]
    right_only = [it for it in items if it.bbox[0] >= mid - page_width * 0.03]
    spanning = [it for it in items if it not in left_only and it not in right_only]

    # Detect genuine 2-column layout: substantial content on both sides and few spanning blocks
    is_two_col = (
        len(left_only) >= 3
        and len(right_only) >= 3
        and len(spanning) <= max(2, int(len(items) * 0.25))
    )

    if not is_two_col:
        return sorted(items, key=lambda it: (round(it.bbox[1], 1), round(it.bbox[0], 1)))

    # Place full-width top headers first, then left column, then right column, then bottom footers
    top_spanning = sorted(
        [it for it in spanning if it.bbox[3] <= min((x.bbox[1] for x in left_only + right_only), default=9999) + 20],
        key=lambda it: (it.bbox[1], it.bbox[0]),
    )
    bottom_spanning = sorted(
        [it for it in spanning if it not in top_spanning],
        key=lambda it: (it.bbox[1], it.bbox[0]),
    )
    left_sorted = sorted(left_only, key=lambda it: (it.bbox[1], it.bbox[0]))
    right_sorted = sorted(right_only, key=lambda it: (it.bbox[1], it.bbox[0]))
    return top_spanning + left_sorted + right_sorted + bottom_spanning


def _extract_block_text_verbatim(block: Dict[str, Any]) -> str:
    """Reconstruct block text verbatim from PyMuPDF dict lines/spans."""
    lines_out: List[str] = []
    for line in block.get("lines", []):
        spans = line.get("spans", [])
        if not spans:
            continue
        parts: List[str] = []
        prev_x1: Optional[float] = None
        for sp in spans:
            txt = normalize_ligatures(sp.get("text", ""))
            if not txt:
                continue
            bbox = sp.get("bbox", [0, 0, 0, 0])
            # Preserve intentional spacing between spans on the same line
            if prev_x1 is not None and parts and not parts[-1].endswith(" ") and not txt.startswith(" "):
                gap = bbox[0] - prev_x1
                font_size = sp.get("size", 10.0) or 10.0
                if gap > font_size * 0.25:
                    parts.append(" ")
            parts.append(txt)
            prev_x1 = bbox[2]
        line_str = "".join(parts).rstrip()
        if line_str:
            lines_out.append(line_str)
    return "\\n".join(lines_out)


def _clean_table_rows(raw_table: List[List[Optional[str]]]) -> Optional[Tuple[List[str], List[List[str]]]]:
    if not raw_table or len(raw_table) < 2:
        return None
    cleaned: List[List[str]] = []
    for row in raw_table:
        cells = [normalize_ligatures((c or "").strip()).replace("\\n", " ") for c in row]
        if any(cells):
            cleaned.append(cells)
    if len(cleaned) < 2:
        return None
    # Ensure at least 2 columns with real content
    max_cols = max(len(r) for r in cleaned)
    if max_cols < 2:
        return None
    # Pad uneven rows
    cleaned = [r + [""] * (max_cols - len(r)) for r in cleaned]
    # Decide whether first row is a header or data (medical lab tables often have 2 cols: Test | Value)
    first = cleaned[0]
    header_keywords = {"test", "parameter", "lab", "laboratory", "value", "result", "reference", "vital", "measurement", "finding", "component", "specimen"}
    first_lower = " ".join(first).lower()
    has_header = any(kw in first_lower for kw in header_keywords) or (max_cols >= 3)
    if has_header:
        return first, cleaned[1:]
    return [], cleaned


def _detect_repeated_image_xrefs(doc: fitz.Document) -> set:
    """Identify logos/headers/watermarks repeated across most pages."""
    if len(doc) < 3:
        return set()
    xref_pages: Counter = Counter()
    for page in doc:
        seen_on_page = set()
        for img in page.get_images(full=True):
            xref = img[0]
            if xref not in seen_on_page:
                seen_on_page.add(xref)
                xref_pages[xref] += 1
    threshold = max(3, int(len(doc) * 0.6))
    return {xref for xref, count in xref_pages.items() if count >= threshold}


def _extract_flow_items_native(
    pdf_path: Path,
    media_dir: Path,
    assessment_id: str,
) -> Tuple[List[FlowItem], List[str], int, bool, List[str]]:
    """
    Extract all pages' text, tables, and figures in accurate reading order,
    and render every PDF page to PNG for 1-click source verification.
    """
    pages_dir = media_dir / "pages"
    figures_dir = media_dir / "figures"
    pages_dir.mkdir(parents=True, exist_ok=True)
    figures_dir.mkdir(parents=True, exist_ok=True)

    doc = fitz.open(str(pdf_path))
    page_count = len(doc)
    repeated_xrefs = _detect_repeated_image_xrefs(doc)

    page_image_urls: List[str] = []
    all_flow_items: List[FlowItem] = []
    warnings: List[str] = []
    total_chars = 0
    table_counter = 0
    image_counter = 0

    with pdfplumber.open(str(pdf_path)) as plumber_doc:
        for page_idx in range(page_count):
            page_num = page_idx + 1
            fitz_page = doc[page_idx]
            plumber_page = plumber_doc.pages[page_idx]
            page_rect = fitz_page.rect
            page_w, page_h = page_rect.width, page_rect.height

            # 1. Render full source page PNG for 1-click verification during review
            page_pix = fitz_page.get_pixmap(dpi=160, alpha=False)
            page_filename = f"page_{page_num}.png"
            page_pix.save(str(pages_dir / page_filename))
            page_image_urls.append(f"/media/{assessment_id}/pages/{page_filename}")

            page_items: List[FlowItem] = []

            # 2. Extract structured tables via pdfplumber
            table_bboxes: List[Tuple[float, float, float, float]] = []
            try:
                found_tables = plumber_page.find_tables(
                    table_settings={
                        "vertical_strategy": "lines",
                        "horizontal_strategy": "lines",
                        "snap_tolerance": 4,
                        "join_tolerance": 4,
                    }
                )
                for tbl in found_tables:
                    raw = tbl.extract()
                    parsed_tbl = _clean_table_rows(raw)
                    if not parsed_tbl:
                        continue
                    headers, rows = parsed_tbl
                    bbox = tuple(tbl.bbox)
                    table_bboxes.append(bbox)
                    table_counter += 1
                    tbl_id = f"tbl_{table_counter}"
                    page_items.append(
                        FlowItem(
                            kind="table",
                            page=page_num,
                            bbox=bbox,
                            table=TableBlock(id=tbl_id, headers=headers, rows=rows),
                        )
                    )
            except Exception as exc:
                warnings.append(f"Page {page_num}: table detection fallback ({exc})")

            # 3. Extract embedded figures (rendered from page clip at 220 DPI to preserve arrows/labels!)
            seen_img_rects: List[Tuple[float, float, float, float]] = []
            for img_info in fitz_page.get_images(full=True):
                xref = img_info[0]
                if xref in repeated_xrefs:
                    continue
                rects = fitz_page.get_image_rects(xref)
                for r in rects:
                    # Skip tiny icons or full-page background/watermark layers
                    if r.width < 45 or r.height < 45:
                        continue
                    area_ratio = (r.width * r.height) / max(1.0, page_w * page_h)
                    if area_ratio > 0.90:
                        continue
                    bbox = (r.x0, r.y0, r.x1, r.y1)
                    # Deduplicate overlapping image rects
                    if any(_rect_intersects(bbox, prev, pad=-6.0) for prev in seen_img_rects):
                        continue
                    seen_img_rects.append(bbox)

                    # Pad slightly so nearby arrows/labels drawn at edge of figure stay visible
                    clip = fitz.Rect(
                        max(0, r.x0 - 4),
                        max(0, r.y0 - 4),
                        min(page_w, r.x1 + 4),
                        min(page_h, r.y1 + 4),
                    )
                    fig_pix = fitz_page.get_pixmap(clip=clip, dpi=220, alpha=False)
                    image_counter += 1
                    fig_id = f"img_{image_counter}"
                    fig_filename = f"{fig_id}_p{page_num}.png"
                    fig_pix.save(str(figures_dir / fig_filename))
                    page_items.append(
                        FlowItem(
                            kind="image",
                            page=page_num,
                            bbox=bbox,
                            image=ImageAsset(
                                id=fig_id,
                                url=f"/media/{assessment_id}/figures/{fig_filename}",
                                page=page_num,
                                width=fig_pix.width,
                                height=fig_pix.height,
                            ),
                        )
                    )

            # 4. Extract text blocks verbatim, skipping blocks already captured inside structured tables
            text_dict = fitz_page.get_text("dict", flags=fitz.TEXT_PRESERVE_WHITESPACE)
            for block in text_dict.get("blocks", []):
                if block.get("type") != 0:  # text blocks only
                    continue
                bbox = tuple(block.get("bbox", (0, 0, 0, 0)))
                if any(_rect_center_inside(bbox, tb) for tb in table_bboxes):
                    continue
                txt = _extract_block_text_verbatim(block)
                if not txt.strip():
                    continue
                if _is_page_number_noise(txt, bbox, page_h):
                    continue
                total_chars += len(txt.strip())
                page_items.append(
                    FlowItem(
                        kind="text",
                        page=page_num,
                        bbox=bbox,
                        text=txt,
                    )
                )

            ordered = _sort_reading_order(page_items, page_w)
            all_flow_items.extend(ordered)

    doc.close()

    avg_chars_per_page = total_chars / max(1, page_count)
    is_scanned = avg_chars_per_page < 60
    if is_scanned:
        warnings.append(
            "This PDF appears to be scanned or image-based (very little embedded text found). "
            "Use AI Vision mode with a Gemini or OpenAI API key for full text extraction."
        )

    return all_flow_items, page_image_urls, page_count, is_scanned, warnings


# --- Question / Choice / Answer / Explanation Parser ---

# Patterns for question headers
RE_EXPLICIT_Q = re.compile(
    r"^\\s*(?:Question|Q\\.?|Item|Case|Problem)\\s*#?\\s*(\\d{1,4})\\s*(?:[\\.\\:\\)\\-]\\s*|\\s+)(.*)$",
    re.IGNORECASE,
)
RE_NUMBERED_Q = re.compile(
    r"^\\s*(\\d{1,3})\\s*[\\.\\)]\\s+(.+)$"
)
# Patterns for multiple choice options
RE_CHOICE_LINE = re.compile(
    r"^\\s*(?:\\(([A-Ha-h])\\)|([A-Ha-h])[\\.\\)])\\s+(.+)$"
)
# Inline multi-choice on one line e.g. "A. Alpha    B. Beta"
RE_INLINE_CHOICE_SPLIT = re.compile(
    r"(?:\\s{2,}|\\t)(?=(?:\\([A-H]\\)|[A-H][\\.\\)])\\s+)"
)
# Answer / Explanation markers
RE_ANSWER_KEY_SECTION = re.compile(
    r"^\\s*(?:Answer\\s+Key|Answers?\\s*(?:&|and)?\\s*Explanations?|Solutions?|Correct\\s+Answers?)\\s*[:\\-]?\\s*$",
    re.IGNORECASE,
)
RE_INLINE_ANSWER = re.compile(
    r"^\\s*(?:Correct\\s+Answer|Answer|Key|Ans\\.?)\\s*[:\\-]\\s*\\(?([A-Ha-h])\\)?(?:\\s*[\\.\\:\\-]\\s*(.*)|\\s+(.*))?$",
    re.IGNORECASE,
)
RE_EXPLANATION_START = re.compile(
    r"^\\s*(?:Explanation|Rationale|Discussion|Educational\\s+Objective|Key\\s+Point|Solution)\\s*[:\\-]?\\s*(.*)$",
    re.IGNORECASE,
)


def _join_wrapped_lines(lines: List[str]) -> str:
    """
    Join wrapped PDF lines cleanly into paragraphs without losing or altering characters.
    Preserves intentional blank lines and bullet/numbered sub-items.
    """
    out: List[str] = []
    for raw_line in lines:
        line = raw_line.rstrip()
        if not line.strip():
            if out and out[-1] != "":
                out.append("")
            continue
        if not out or out[-1] == "":
            out.append(line.strip())
            continue
        # Keep table/image markers on their own line
        if line.strip().startswith("[[TABLE_") or line.strip().startswith("[[IMAGE_"):
            out.append(line.strip())
            continue
        if out[-1].startswith("[[TABLE_") or out[-1].startswith("[[IMAGE_"):
            out.append(line.strip())
            continue
        # Keep bullet points or sub-headers on new line
        if re.match(r"^\\s*([•\\-–—\\*]|\\d+[\\.\\)])\\s+", line):
            out.append(line.strip())
            continue
        # Otherwise join to previous paragraph line with a space
        out[-1] = out[-1] + " " + line.strip()
    return "\\n\\n".join(p for p in out if p != "")


def _compute_verbatim_score(raw_source: str, parsed_parts: List[str]) -> float:
    """
    Compare character/word preservation between raw extracted PDF text and parsed question text.
    Returns a 0-100 percentage indicating how faithfully the source text was preserved.
    """
    def normalize_tokens(s: str) -> Counter:
        # Remove internal placeholders and structural section labels
        s = re.sub(r"\\[\\[(?:TABLE|IMAGE)_[^\\]]+\\]\\]", " ", s)
        s = re.sub(
            r"(?im)^\\s*(?:Correct\\s+Answer|Answer|Key|Ans\\.?|Explanation|Rationale|Discussion|Educational\\s+Objective|Key\\s+Point|Solution)\\s*[:\\-]?\\s*",
            " ",
            s,
        )
        # Keep alphanumeric & medical numeric tokens
        tokens = [t.strip(".") for t in re.findall(r"[A-Za-z0-9°µμ%\\./\\-\\+]+", s.lower()) if t.strip(".")]
        return Counter(tokens)

    raw_c = normalize_tokens(raw_source)
    if not raw_c:
        return 100.0
    parsed_c = normalize_tokens(" ".join(parsed_parts))
    matched = sum((raw_c & parsed_c).values())
    total = sum(raw_c.values())
    return round(min(100.0, (matched / max(1, total)) * 100.0), 1)


def _parse_answer_key_section(lines: List[Tuple[str, int]]) -> Dict[int, Tuple[Optional[str], str]]:
    """
    Parse an end-of-document Answer Key section into {question_number: (letter, explanation)}.
    Handles formats like:
      1. B
      1. (B) Explanation text...
      Question 1: Correct Answer: B. Explanation...
    """
    results: Dict[int, Tuple[Optional[str], str]] = {}
    current_num: Optional[int] = None
    current_ans: Optional[str] = None
    current_exp_lines: List[str] = []

    def flush():
        nonlocal current_num, current_ans, current_exp_lines
        if current_num is not None:
            exp = _join_wrapped_lines(current_exp_lines).strip()
            results[current_num] = (current_ans, exp)
        current_num = None
        current_ans = None
        current_exp_lines = []

    re_key_item = re.compile(
        r"^\\s*(?:Question\\s+|Q\\.?\\s*|Item\\s+)?(\\d{1,3})\\s*[\\.\\:\\)]\\s*(?:(?:Correct\\s+)?Answer\\s*[:\\-]\\s*)?\\(?([A-Ha-h])\\)?(?:\\s*[\\.\\:\\-\\)]\\s*(.*)|\\s+(.*))?$",
        re.IGNORECASE,
    )
    re_key_q_only = re.compile(
        r"^\\s*(?:Question|Q\\.?|Item)\\s*#?\\s*(\\d{1,3})\\s*[\\.\\:\\)\\-]?\\s*(.*)$",
        re.IGNORECASE,
    )

    for line, _page in lines:
        s = line.strip()
        if not s:
            if current_num is not None:
                current_exp_lines.append("")
            continue

        m = re_key_item.match(s)
        if m:
            flush()
            current_num = int(m.group(1))
            current_ans = m.group(2).upper()
            rest = (m.group(3) or m.group(4) or "").strip()
            if rest:
                # Strip leading "Explanation:" if present
                rest = re.sub(r"^(?:Explanation|Rationale|Discussion)\\s*[:\\-]\\s*", "", rest, flags=re.IGNORECASE)
                if rest:
                    current_exp_lines.append(rest)
            continue

        m2 = re_key_q_only.match(s)
        if m2 and (current_num is None or int(m2.group(1)) != current_num):
            flush()
            current_num = int(m2.group(1))
            rest = m2.group(2).strip()
            if rest:
                ans_m = RE_INLINE_ANSWER.match(rest)
                if ans_m:
                    current_ans = ans_m.group(1).upper()
                    tail = (ans_m.group(2) or ans_m.group(3) or "").strip()
                    if tail:
                        current_exp_lines.append(tail)
                else:
                    current_exp_lines.append(rest)
            continue

        if current_num is not None:
            ans_m = RE_INLINE_ANSWER.match(s)
            if ans_m and current_ans is None:
                current_ans = ans_m.group(1).upper()
                tail = (ans_m.group(2) or ans_m.group(3) or "").strip()
                if tail:
                    current_exp_lines.append(tail)
                continue
            exp_m = RE_EXPLANATION_START.match(s)
            if exp_m:
                tail = exp_m.group(1).strip()
                if tail:
                    current_exp_lines.append(tail)
                continue
            current_exp_lines.append(s)

    flush()
    return results


def _parse_flow_items_to_questions(flow_items: List[FlowItem]) -> Tuple[List[Question], List[str]]:
    """
    Convert ordered FlowItems (text, tables, images) into structured Question objects
    while preserving 100% verbatim source text and exact figure/table attachment.
    """
    warnings: List[str] = []
    tables_by_id: Dict[str, TableBlock] = {}
    images_by_id: Dict[str, ImageAsset] = {}

    # Flatten into a sequence of (line_text, page_num) with placeholders for tables & images
    stream: List[Tuple[str, int]] = []
    for item in flow_items:
        if item.kind == "table" and item.table is not None:
            tables_by_id[item.table.id] = item.table
            stream.append((f"[[TABLE_{item.table.id}]]", item.page))
        elif item.kind == "image" and item.image is not None:
            images_by_id[item.image.id] = item.image
            stream.append((f"[[IMAGE_{item.image.id}]]", item.page))
        elif item.kind == "text":
            for raw_line in item.text.splitlines():
                # Split side-by-side choices on the same line if present
                if RE_CHOICE_LINE.match(raw_line):
                    parts = RE_INLINE_CHOICE_SPLIT.split(raw_line)
                    for p in parts:
                        if p.strip():
                            stream.append((p.strip(), item.page))
                else:
                    stream.append((raw_line, item.page))
            stream.append(("", item.page))  # preserve block break

    # Check for a trailing Answer Key section
    answer_key_start_idx: Optional[int] = None
    for idx, (line, _pg) in enumerate(stream):
        if RE_ANSWER_KEY_SECTION.match(line.strip()):
            # Only treat as trailing answer key if it's past the first 25% of the document
            if idx >= len(stream) * 0.2:
                answer_key_start_idx = idx
                break

    main_stream = stream[:answer_key_start_idx] if answer_key_start_idx is not None else stream
    key_stream = stream[answer_key_start_idx + 1:] if answer_key_start_idx is not None else []
    answer_key_map = _parse_answer_key_section(key_stream) if key_stream else {}

    # Segment main_stream into raw question chunks
    @dataclass
    class RawChunk:
        number: int
        lines: List[Tuple[str, int]] = field(default_factory=list)

    chunks: List[RawChunk] = []
    expected_next = 1

    def _looks_like_question_start(idx: int, line: str) -> Optional[Tuple[int, str]]:
        s = line.strip()
        if not s:
            return None
        m_exp = RE_EXPLICIT_Q.match(s)
        if m_exp:
            num = int(m_exp.group(1))
            rest = m_exp.group(2).strip()
            return num, rest

        m_num = RE_NUMBERED_Q.match(s)
        if m_num:
            num = int(m_num.group(1))
            rest = m_num.group(2).strip()
            # Guard against numbered lists inside explanations or stems:
            # Accept if it matches expected_next, or is 1 when no chunks yet,
            # or if we have already seen choices in the current chunk.
            has_choices_in_current = False
            if chunks:
                has_choices_in_current = any(
                    RE_CHOICE_LINE.match(l.strip()) for l, _ in chunks[-1].lines
                )
            if not chunks and num == 1:
                return num, rest
            if chunks and num == expected_next and (has_choices_in_current or len(chunks[-1].lines) >= 3):
                return num, rest
            # Also allow skipping a number if current chunk already has choices and num is close
            if chunks and has_choices_in_current and expected_next <= num <= expected_next + 3:
                return num, rest
        return None

    preface_images: List[Tuple[str, int]] = []

    for idx, (line, page) in enumerate(main_stream):
        q_start = _looks_like_question_start(idx, line)
        if q_start is not None:
            num, rest = q_start
            chunk = RawChunk(number=num)
            if preface_images and not chunks:
                chunk.lines.extend(preface_images)
                preface_images = []
            if rest:
                chunk.lines.append((rest, page))
            else:
                chunk.lines.append(("", page))
            chunks.append(chunk)
            expected_next = num + 1
        else:
            if chunks:
                chunks[-1].lines.append((line, page))
            elif line.strip().startswith("[[IMAGE_"):
                preface_images.append((line, page))

    # Fallback: if no numbered questions were detected, treat the whole document as 1 question
    if not chunks and main_stream:
        warnings.append(
            "Could not automatically detect numbered question headers; grouped content into a single item. "
            "You can inspect the source PDF pages or try AI Vision mode."
        )
        chunks.append(RawChunk(number=1, lines=main_stream))

    questions: List[Question] = []
    for chunk in chunks:
        stem_lines: List[str] = []
        choices: List[ChoiceItem] = []
        explanation_lines: List[str] = []
        correct_answer: Optional[str] = None
        q_tables: List[TableBlock] = []
        q_images: List[ImageAsset] = []
        pages_seen: List[int] = []
        raw_text_lines: List[str] = []

        state = "stem"  # "stem" | "choices" | "explanation"
        current_choice_label: Optional[str] = None
        current_choice_lines: List[str] = []

        def flush_choice():
            nonlocal current_choice_label, current_choice_lines
            if current_choice_label is not None:
                choices.append(
                    ChoiceItem(
                        label=current_choice_label,
                        text=_join_wrapped_lines(current_choice_lines).strip(),
                    )
                )
            current_choice_label = None
            current_choice_lines = []

        for line, page in chunk.lines:
            if page not in pages_seen:
                pages_seen.append(page)
            s = line.strip()

            # Track embedded tables
            tbl_m = re.fullmatch(r"\\[\\[TABLE_(tbl_\\d+)\\]\\]", s)
            if tbl_m:
                tid = tbl_m.group(1)
                if tid in tables_by_id:
                    q_tables.append(tables_by_id[tid])
                    # Record table cell text in raw source for audit
                    tb = tables_by_id[tid]
                    raw_text_lines.append(" ".join(tb.headers + [c for r in tb.rows for c in r]))
                if state == "stem":
                    stem_lines.append(s)
                elif state == "explanation":
                    explanation_lines.append(s)
                else:
                    stem_lines.append(s)
                continue

            # Track embedded images
            img_m = re.fullmatch(r"\\[\\[IMAGE_(img_\\d+)\\]\\]", s)
            if img_m:
                iid = img_m.group(1)
                if iid in images_by_id:
                    q_images.append(images_by_id[iid])
                continue

            if s:
                raw_text_lines.append(s)

            # Check for inline answer line
            ans_m = RE_INLINE_ANSWER.match(s)
            if ans_m and (state in ("choices", "explanation") or choices):
                flush_choice()
                correct_answer = ans_m.group(1).upper()
                tail = (ans_m.group(2) or ans_m.group(3) or "").strip()
                state = "explanation"
                if tail:
                    tail = re.sub(r"^(?:Explanation|Rationale|Discussion)\\s*[:\\-]\\s*", "", tail, flags=re.IGNORECASE)
                    if tail:
                        explanation_lines.append(tail)
                continue

            # Check for explanation header
            exp_m = RE_EXPLANATION_START.match(s)
            if exp_m and (choices or correct_answer):
                flush_choice()
                state = "explanation"
                tail = exp_m.group(1).strip()
                if tail:
                    explanation_lines.append(tail)
                continue

            # Check for multiple choice option
            ch_m = RE_CHOICE_LINE.match(s)
            if ch_m and state != "explanation":
                label = (ch_m.group(1) or ch_m.group(2)).upper()
                ch_text = ch_m.group(3).strip()
                # Validate plausible choice progression (starts at A or next letter)
                existing_labels = [c.label for c in choices]
                if current_choice_label:
                    existing_labels.append(current_choice_label)
                valid_choice = (
                    (not existing_labels and label == "A")
                    or (existing_labels and ord(label) == ord(existing_labels[-1]) + 1)
                    or (existing_labels and label not in existing_labels and ord(label) > ord(existing_labels[-1]))
                )
                if valid_choice:
                    flush_choice()
                    state = "choices"
                    current_choice_label = label
                    current_choice_lines = [ch_text]
                    continue

            # Append to current state
            if state == "stem":
                stem_lines.append(line)
            elif state == "choices":
                if s:
                    current_choice_lines.append(s)
            elif state == "explanation":
                explanation_lines.append(line)

        flush_choice()

        # Merge from end-of-document Answer Key if available
        if chunk.number in answer_key_map:
            key_ans, key_exp = answer_key_map[chunk.number]
            if key_ans and not correct_answer:
                correct_answer = key_ans
            if key_exp and not explanation_lines:
                explanation_lines = [key_exp]

        stem_text = _join_wrapped_lines(stem_lines).strip()
        explanation_text = _join_wrapped_lines(explanation_lines).strip()

        # Compute verbatim transcription audit score
        raw_source_text = "\\n".join(raw_text_lines)
        parsed_parts = [stem_text, explanation_text, correct_answer or ""] + [f"{c.label} {c.text}" for c in choices]
        for tb in q_tables:
            parsed_parts.append(" ".join(tb.headers + [cell for row in tb.rows for cell in row]))
        verbatim_score = _compute_verbatim_score(raw_source_text, parsed_parts)

        q_warnings: List[str] = []
        if len(choices) < 2:
            q_warnings.append(f"Only {len(choices)} answer choice(s) detected; check source PDF page.")
        if verbatim_score < 95.0:
            q_warnings.append(f"Verbatim coverage is {verbatim_score}%; verify against source PDF page.")

        questions.append(
            Question(
                id=f"q_{chunk.number}_{uuid.uuid4().hex[:6]}",
                number=chunk.number,
                stem=stem_text,
                choices=choices,
                correct_answer=correct_answer,
                explanation=explanation_text,
                tables=q_tables,
                images=q_images,
                source_pages=sorted(pages_seen) if pages_seen else [1],
                raw_source_text=raw_source_text,
                audit=QuestionAudit(
                    verbatim_score=verbatim_score,
                    method="native",
                    warnings=q_warnings,
                ),
            )
        )

    return questions, warnings


# --- Optional AI Vision Extraction (Gemini / OpenAI) for Scanned PDFs ---

VERBATIM_AI_PROMPT = """You are a precision medical exam transcriber. Extract EVERY multiple-choice question from these PDF page images into strict JSON.

CRITICAL TRANSCRIPTION RULES:
1. Transcribe EVERY word, number, decimal, laboratory value, unit (mg/dL, mEq/L, °C, mm Hg, /mm³, etc.), and punctuation mark 100% VERBATIM.
2. NEVER paraphrase, summarize, correct typos, or omit any clinical detail.
3. Preserve laboratory/vital-sign tables in the \`tables\` array with exact headers and rows, and place \`[[TABLE_1]]\`, \`[[TABLE_2]]\`, etc. inside \`stem\` where the table appears.
4. Keep answer choices labeled A, B, C, D, E... verbatim.
5. If an answer key or explanation is visible, include \`correct_answer\` (single uppercase letter or null) and \`explanation\` verbatim.
6. Record \`source_pages\` as 1-indexed page numbers matching the page numbers provided.

Return ONLY valid JSON matching this exact schema:
{
  "questions": [
    {
      "number": 1,
      "stem": "Full verbatim question stem...",
      "choices": [
        {"label": "A", "text": "Verbatim choice A"},
        {"label": "B", "text": "Verbatim choice B"}
      ],
      "correct_answer": "B",
      "explanation": "Full verbatim explanation or empty string",
      "tables": [
        {"id": "tbl_1", "headers": ["Test", "Result"], "rows": [["Hemoglobin", "9.2 g/dL"]]}
      ],
      "source_pages": [1]
    }
  ]
}"""


def _extract_json_from_llm_text(text: str) -> Dict[str, Any]:
    text = text.strip()
    if text.startswith("\`\`\`"):
        text = re.sub(r"^\`\`\`(?:json)?\\s*", "", text)
        text = re.sub(r"\\s*\`\`\`$", "", text)
    return json.loads(text)


async def _call_gemini_vision(page_png_paths: List[Tuple[int, Path]], api_key: str) -> List[Dict[str, Any]]:
    parts: List[Dict[str, Any]] = [
        {"text": VERBATIM_AI_PROMPT + f"\\n\\nPages provided: {[p for p, _ in page_png_paths]}"}
    ]
    for page_num, path in page_png_paths:
        b64 = base64.b64encode(path.read_bytes()).decode("ascii")
        parts.append({"text": f"--- PAGE {page_num} ---"})
        parts.append({"inline_data": {"mime_type": "image/png", "data": b64}})

    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key={api_key}"
    payload = {
        "contents": [{"parts": parts}],
        "generationConfig": {
            "temperature": 0.0,
            "responseMimeType": "application/json",
        },
    }
    async with httpx.AsyncClient(timeout=120.0) as client:
        resp = await client.post(url, json=payload)
        if resp.status_code != 200:
            raise RuntimeError(f"Gemini API error ({resp.status_code}): {resp.text[:300]}")
        data = resp.json()
    text = data["candidates"][0]["content"]["parts"][0]["text"]
    parsed = _extract_json_from_llm_text(text)
    return parsed.get("questions", [])


async def _call_openai_vision(page_png_paths: List[Tuple[int, Path]], api_key: str) -> List[Dict[str, Any]]:
    content: List[Dict[str, Any]] = [
        {"type": "text", "text": VERBATIM_AI_PROMPT + f"\\n\\nPages provided: {[p for p, _ in page_png_paths]}"}
    ]
    for page_num, path in page_png_paths:
        b64 = base64.b64encode(path.read_bytes()).decode("ascii")
        content.append({"type": "text", "text": f"--- PAGE {page_num} ---"})
        content.append({
            "type": "image_url",
            "image_url": {"url": f"data:image/png;base64,{b64}", "detail": "high"},
        })

    url = "https://api.openai.com/v1/chat/completions"
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    payload = {
        "model": "gpt-4o",
        "temperature": 0.0,
        "response_format": {"type": "json_object"},
        "messages": [{"role": "user", "content": content}],
    }
    async with httpx.AsyncClient(timeout=120.0) as client:
        resp = await client.post(url, headers=headers, json=payload)
        if resp.status_code != 200:
            raise RuntimeError(f"OpenAI API error ({resp.status_code}): {resp.text[:300]}")
        data = resp.json()
    text = data["choices"][0]["message"]["content"]
    parsed = _extract_json_from_llm_text(text)
    return parsed.get("questions", [])


async def extract_pdf_assessment(
    pdf_path: Path,
    original_filename: str,
    title: Optional[str],
    media_root: Path,
    extraction_mode: str = "auto",  # "native" | "auto" | "gemini" | "openai"
    api_key: Optional[str] = None,
) -> Assessment:
    """
    Main entry point to convert a PDF into a structured UWorld-style Assessment.
    Always renders source page PNGs and extracts embedded figures.
    """
    assessment_id = uuid.uuid4().hex[:12]
    media_dir = media_root / assessment_id
    media_dir.mkdir(parents=True, exist_ok=True)

    flow_items, page_image_urls, page_count, is_scanned, warnings = _extract_flow_items_native(
        pdf_path=pdf_path,
        media_dir=media_dir,
        assessment_id=assessment_id,
    )

    # Collect extracted images by page so AI Vision mode can attach them too
    images_by_page: Dict[int, List[ImageAsset]] = {}
    for it in flow_items:
        if it.kind == "image" and it.image is not None:
            images_by_page.setdefault(it.page, []).append(it.image)

    use_ai = extraction_mode in ("gemini", "openai") or (extraction_mode == "auto" and is_scanned and bool(api_key))
    used_method = "native"
    questions: List[Question] = []

    if use_ai:
        if not api_key:
            raise ValueError(f"API key is required for {extraction_mode} AI Vision mode.")
        provider = "openai" if extraction_mode == "openai" else "gemini"
        used_method = f"ai_vision_{provider}"
        pages_dir = media_dir / "pages"
        all_pages = [(i + 1, pages_dir / f"page_{i + 1}.png") for i in range(page_count)]

        # Process in batches of 4 pages to stay within token limits and maintain accuracy
        raw_ai_questions: List[Dict[str, Any]] = []
        batch_size = 4
        for start in range(0, len(all_pages), batch_size):
            batch = all_pages[start : start + batch_size]
            if provider == "openai":
                batch_qs = await _call_openai_vision(batch, api_key)
            else:
                batch_qs = await _call_gemini_vision(batch, api_key)
            raw_ai_questions.extend(batch_qs)

        # Merge / build Question objects
        for idx, qd in enumerate(raw_ai_questions, start=1):
            src_pages = qd.get("source_pages") or [1]
            attached_imgs: List[ImageAsset] = []
            for sp in src_pages:
                attached_imgs.extend(images_by_page.get(int(sp), []))
            q_tables = [
                TableBlock(
                    id=t.get("id", f"tbl_{ti + 1}"),
                    headers=t.get("headers", []),
                    rows=t.get("rows", []),
                )
                for ti, t in enumerate(qd.get("tables") or [])
            ]
            q_choices = [
                ChoiceItem(label=str(c.get("label", "")).upper(), text=str(c.get("text", "")))
                for c in (qd.get("choices") or [])
            ]
            ans = qd.get("correct_answer")
            ans_clean = str(ans).strip().upper()[:1] if ans else None
            questions.append(
                Question(
                    id=f"q_{qd.get('number', idx)}_{uuid.uuid4().hex[:6]}",
                    number=int(qd.get("number", idx)),
                    stem=str(qd.get("stem", "")),
                    choices=q_choices,
                    correct_answer=ans_clean,
                    explanation=str(qd.get("explanation", "")),
                    tables=q_tables,
                    images=attached_imgs,
                    source_pages=[int(p) for p in src_pages],
                    raw_source_text="",
                    audit=QuestionAudit(
                        verbatim_score=99.0,
                        method=used_method,
                        warnings=["Transcribed via AI Vision — use 'View Source PDF Page' during review to double-check critical values."],
                    ),
                )
            )
    else:
        questions, parse_warnings = _parse_flow_items_to_questions(flow_items)
        warnings.extend(parse_warnings)

    avg_score = (
        round(sum(q.audit.verbatim_score for q in questions) / len(questions), 1)
        if questions
        else 0.0
    )
    total_images = sum(len(q.images) for q in questions)
    clean_title = (title or "").strip() or Path(original_filename).stem.replace("_", " ").replace("-", " ")

    return Assessment(
        id=assessment_id,
        title=clean_title,
        filename=original_filename,
        created_at=datetime.now(timezone.utc).isoformat(),
        page_count=page_count,
        question_count=len(questions),
        image_count=total_images,
        extraction_method=used_method,
        avg_verbatim_score=avg_score,
        is_scanned=is_scanned,
        warnings=warnings,
        page_images=page_image_urls,
        questions=questions,
    )
`,d=`"""
Read a separate answer document (PDF) and match it to an assessment's questions.

Matching is by question number. Anything ambiguous is left unmatched and
reported, because a wrong answer key is worse than a missing one.
"""
from __future__ import annotations

import re
import tempfile
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .extractor import (
    FlowItem,
    _extract_flow_items_native,
    _join_wrapped_lines,
    _parse_flow_items_to_questions,
)

SUMMARY_PREFIX = "Matched answers for"
LETTER = r"\\(?([A-H])\\)?"
NUMBER = r"#?(\\d{1,3})"

# "Question 12", "Q12:", "Item 12 of 50"
RE_STRONG_HEADER = re.compile(
    rf"^(?:Question|Item|Q)\\s*\\.?\\s*{NUMBER}\\b(?:\\s+of\\s+\\d+)?\\s*[.:)\\-–—]*\\s*(.*)$", re.IGNORECASE
)
# "12. ..." / "12) ..."
RE_NUMBER_HEADER = re.compile(rf"^{NUMBER}\\s*[.:)\\-–—]\\s*(.*)$")
# "Correct Answer: B", "Answer B", "The correct answer is (B)"
RE_ANSWER = re.compile(
    r"^(?i:(?:the\\s+)?(?:correct\\s+(?:answer|choice|option)|answer|ans|key(?=\\s*[:=]))(?:\\s+(?:choice|option))?(?:\\s+is)?)"
    rf"\\s*[.:=\\-–—]?\\s*{LETTER}(?=$|[\\s.:,;)\\-–—])"
    # "Answer B is incorrect because ..." is discussion, not the key
    r"(?!\\s+(?:is|was|would|and|or)\\b(?!\\s+(?:the\\s+)?correct))\\s*[.:,;\\-–—]*\\s*(.*)$"
)
# A letter that is clearly the answer: "B", "(B) text", "B. Text", "B - text",
# but not "E. coli" or "A-fib"
RE_LEADING_LETTER = re.compile(
    r"^(?:\\(([A-H])\\)|([A-H])(?=$|[:)]|\\.(?!\\s*[a-z])|\\s+[\\-–—]\\s))\\s*[.:)\\-–—]*\\s*(.*)$"
)
# "B Because ...", but not "B cells" or "A 62-year-old man"
RE_SPACED_LETTER = re.compile(r"^([A-H])\\s+(?=[A-Z][a-z])(.*)$")
RE_EXPLANATION_LABEL = re.compile(r"^(?:Explanation|Rationale|Discussion)\\s*[:\\-–—]\\s*", re.IGNORECASE)

PAIR = r"\\d{1,3}\\s*[.:)\\-–—]?\\s*\\(?[A-H]\\)?"
RE_PAIR_LINE = re.compile(rf"^{PAIR}(?:[\\s,;|]+{PAIR})*[\\s,;|]*$")
RE_PAIR = re.compile(rf"{NUMBER}\\s*[.:)\\-–—]?\\s*{LETTER}")
RE_ONLY_NUMBER = re.compile(rf"^{NUMBER}[.)]?$")
RE_ONLY_LETTER = re.compile(rf"^{LETTER}[.)]?$")


@dataclass
class Entry:
    letter: Optional[str] = None
    lines: List[str] = field(default_factory=list)


def _read_table(rows: List[List[str]]) -> Optional[Dict[int, Entry]]:
    """Read an answer grid laid out in rows (1 | B | why) or columns (1 2 3 / B C D)."""
    found: Dict[int, Entry] = {}
    for row, below in zip(rows, rows[1:] + [[]]):
        cells = [c.strip() for c in row]
        numbers = [RE_ONLY_NUMBER.match(c) for c in cells]
        letters = [RE_ONLY_LETTER.match(c) for c in cells]
        pairs = [i for i in range(len(cells) - 1) if numbers[i] and letters[i + 1]]
        for i in pairs:
            # Extra cells are an explanation only when the row describes one question
            extra = [c for c in cells[i + 2 :] if c] if len(pairs) == 1 else []
            found[int(numbers[i].group(1))] = Entry(letters[i + 1].group(1), extra)
        if not pairs and below and sum(map(bool, numbers)) >= 2:
            for num, cell in zip(numbers, below):
                letter = RE_ONLY_LETTER.match(cell.strip())
                if num and letter:
                    found[int(num.group(1))] = Entry(letter.group(1))
    return found or None


def _to_lines(items: List[FlowItem]) -> Tuple[List[str], Dict[int, Entry]]:
    lines: List[str] = []
    grid: Dict[int, Entry] = {}
    for item in items:
        if item.kind == "text":
            lines.extend(line.strip() for line in item.text.splitlines())
            lines.append("")
        elif item.kind == "table" and item.table is not None:
            rows = [r for r in [item.table.headers, *item.table.rows] if r]
            answers = _read_table(rows)
            if answers:
                grid.update(answers)
            else:
                # Explanations are shown as plain text, so keep other tables readable as text
                lines.extend(["", *(" | ".join(r) for r in rows), ""])
    return lines, grid


def _pair_split_columns(lines: List[str]) -> List[str]:
    """Rejoin keys whose numbers and letters were extracted as separate lines."""
    out: List[str] = []
    tokens = [line for line in lines if line]
    i = 0
    while i < len(tokens):
        n = i
        while n < len(tokens) and RE_ONLY_NUMBER.match(tokens[n]):
            n += 1
        count = n - i
        letters = tokens[n : n + count]
        if count and len(letters) == count and all(RE_ONLY_LETTER.match(t) for t in letters):
            after = tokens[n + count] if n + count < len(tokens) else ""
            if not RE_ONLY_LETTER.match(after):
                out.extend(
                    f"{RE_ONLY_NUMBER.match(a).group(1)}. {RE_ONLY_LETTER.match(b).group(1)}"
                    for a, b in zip(tokens[i:n], letters)
                )
                i = n + count
                continue
        out.append(tokens[i])
        i += 1
    return out if len(out) != len(tokens) else lines


def _letter_at_start(text: str) -> Optional[Tuple[str, str]]:
    m = RE_ANSWER.match(text)
    if m:
        return m.group(1), m.group(2)
    m = RE_LEADING_LETTER.match(text)
    if m:
        return m.group(1) or m.group(2), m.group(3)
    m = RE_SPACED_LETTER.match(text)
    return (m.group(1), m.group(2)) if m else None


def _parse_key_lines(lines: List[str]) -> Dict[int, Entry]:
    lines = _pair_split_columns(lines)
    strong = sum(bool(RE_STRONG_HEADER.match(s)) for s in lines) >= 2
    labelled = sum(bool(RE_ANSWER.match(s)) for s in lines) >= 2

    entries: Dict[int, Entry] = {}
    current: Optional[Entry] = None
    previous: Optional[Entry] = None
    current_num = 0

    for s in lines:
        if RE_PAIR_LINE.match(s):
            pairs = RE_PAIR.findall(s)
            for num, letter in pairs:
                entry = entries.setdefault(int(num), Entry(letter))
                entry.letter = entry.letter or letter
            # Text after a lone "3 B" explains question 3
            current = entry if len(pairs) == 1 else None
            current_num = int(pairs[-1][0])
            continue

        header = RE_STRONG_HEADER.match(s) if strong else RE_NUMBER_HEADER.match(s) or RE_STRONG_HEADER.match(s)
        if header:
            num, rest = int(header.group(1)), header.group(2)
            if strong:
                starts = num != current_num
                lead = _letter_at_start(rest)
            elif labelled:
                # Answers are spelled out ("Answer: B"), so "1. A 62-year-old" is a stem.
                # Numbered lists inside an explanation must not start a new entry.
                m = RE_ANSWER.match(rest)
                lead = (m.group(1), m.group(2)) if m else None
                starts = current is None or (current_num < num <= current_num + 3 and current.letter is not None)
                if previous and current.letter is None and num == current_num:
                    # The number seen before was a list item in the previous explanation
                    previous.lines.extend(current.lines)
                    current.lines = [rest]
                    continue
            else:
                lead = _letter_at_start(rest)
                starts = lead is not None and num > current_num
            if starts:
                previous = current
                current = entries.setdefault(num, Entry())
                current_num = num
                if lead and current.letter is None:
                    current.letter, rest = lead
                    current.lines = []
                if rest:
                    # Keep the number of an unanswered entry: it may turn out to be a list item
                    current.lines.append(rest if current.letter else s)
                continue

        if current is None:
            continue
        m = RE_ANSWER.match(s)
        if m and current.letter is None:
            # Whatever came before the answer was the repeated question, not the explanation
            current.letter = m.group(1)
            current.lines = [m.group(2)] if m.group(2) else []
        else:
            current.lines.append(s)
    return entries


def parse_answer_document(pdf_path: Path) -> Dict[int, Tuple[str, str]]:
    """Return {question number: (letter, explanation)}."""
    with tempfile.TemporaryDirectory() as tmp:
        items, _pages, _count, is_scanned, _warnings = _extract_flow_items_native(Path(pdf_path), Path(tmp), "answers")

    lines, grid = _to_lines(items)
    entries: Dict[int, Entry] = {}

    # A full copy of the exam (choices included) reads best with the question parser
    questions, _ = _parse_flow_items_to_questions([it for it in items if it.kind != "image"])
    complete = [q for q in questions if len(q.choices) >= 2 and q.correct_answer]
    if len(complete) >= 2 or (complete and len(complete) == len(questions)):
        unique = Counter(q.number for q in questions)
        for q in complete:
            if unique[q.number] == 1:
                tables = {t.id: "\\n".join(" | ".join(r) for r in [t.headers, *t.rows] if r) for t in q.tables}
                text = re.sub(r"\\[\\[TABLE_(tbl_\\d+)\\]\\]", lambda m: tables.get(m.group(1), ""), q.explanation)
                entries[q.number] = Entry(q.correct_answer, [text])
    else:
        entries = _parse_key_lines(lines)

    for num, entry in grid.items():
        known = entries.setdefault(num, entry)
        known.letter = known.letter or entry.letter

    result = {
        num: (e.letter, RE_EXPLANATION_LABEL.sub("", _join_wrapped_lines(e.lines).strip()))
        for num, e in entries.items()
        if e.letter
    }
    if not result:
        # Checked after parsing: a real answer key can be very short
        if is_scanned:
            raise ValueError("The answer document looks scanned or empty, so its answers could not be read.")
        raise ValueError(
            'No answers were found in the answer document. It needs numbered answers, like "1. B" or "Question 1 ... Correct Answer: B".'
        )
    return result


def match_answers(questions: List[Dict[str, Any]], answers: Dict[int, Tuple[str, str]]) -> Dict[str, Any]:
    """Match parsed answers to dumped questions. Returns updates by question id and a summary."""
    counts = Counter(q["number"] for q in questions)
    updates: Dict[str, Dict[str, str]] = {}
    missing: List[int] = []
    for q in questions:
        letter, explanation = answers.get(q["number"], (None, ""))
        labels = {c["label"] for c in q["choices"]}
        if not letter or counts[q["number"]] > 1 or letter not in labels:
            missing.append(q["number"])
            continue
        updates[q["id"]] = {"correct_answer": letter}
        if explanation:
            updates[q["id"]]["explanation"] = explanation

    if not updates:
        raise ValueError("None of the answers matched this assessment's question numbers and choices.")
    summary = f"{SUMMARY_PREFIX} {len(updates)} of {len(questions)} questions."
    if missing:
        shown = ", ".join(map(str, missing[:15])) + (", ..." if len(missing) > 15 else "")
        summary += f" No usable answer for: {shown}."
    return {"updates": updates, "summary": summary, "complete": not missing}


def apply_answers(data: Dict[str, Any], matched: Dict[str, Any]) -> Dict[str, Any]:
    """Apply match_answers() output to a dumped Assessment, in place."""
    for q in data["questions"]:
        q.update(matched["updates"].get(q["id"], {}))
    warnings = [w for w in data["warnings"] if not w.startswith(SUMMARY_PREFIX)]
    data["warnings"] = warnings if matched["complete"] else [matched["summary"], *warnings]
    return data
`,u=`"""
Inline an assessment's figures and source pages as compressed data URIs.

Shared by scripts/export_static.py and the in-browser PDF importer
(frontend/src/pdfWorker.js), so both produce the same self-contained format.
"""
from __future__ import annotations

import base64
import io
from pathlib import Path

from PIL import Image


def _file_to_data_uri(path: Path, max_width: int | None = None, as_jpeg: bool = False, quality: int = 72) -> str:
    if not path.exists():
        return ""
    if not max_width and not as_jpeg:
        ext = path.suffix.lower().lstrip(".")
        mime = "image/jpeg" if ext in ("jpg", "jpeg") else "image/png"
        b64 = base64.b64encode(path.read_bytes()).decode("ascii")
        return f"data:{mime};base64,{b64}"

    with Image.open(path) as img:
        if img.mode in ("RGBA", "P") and as_jpeg:
            img = img.convert("RGB")
        if max_width and img.width > max_width:
            ratio = max_width / float(img.width)
            new_h = max(1, int(img.height * ratio))
            img = img.resize((max_width, new_h), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        if as_jpeg:
            img.save(buf, format="JPEG", quality=quality, optimize=True)
            mime = "image/jpeg"
        else:
            img.save(buf, format="PNG", optimize=True)
            mime = "image/png"
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        return f"data:{mime};base64,{b64}"


def _resolve_media_path(url: str, media_dir: Path) -> Path:
    # url is like "/media/<assessment_id>/figures/img.png"
    rel = url.lstrip("/")
    if rel.startswith("media/"):
        rel = rel[len("media/") :]
    return media_dir / rel


def inline_media(data: dict, media_dir: Path, include_source_pages: bool = True) -> dict:
    """Replace media URLs in a dumped Assessment with data URIs, in place."""
    for q in data.get("questions", []):
        for img in q.get("images", []):
            p = _resolve_media_path(img["url"], media_dir)
            if p.exists():
                img["url"] = _file_to_data_uri(p, max_width=1200, as_jpeg=True, quality=88)

    if include_source_pages:
        # Missing pages stay as "" so page numbers keep lining up
        data["page_images"] = [
            _file_to_data_uri(_resolve_media_path(url, media_dir), max_width=1000, as_jpeg=True, quality=68)
            for url in data.get("page_images", [])
        ]
    else:
        data["page_images"] = []
    return data
`;const l="https://cdn.jsdelivr.net/pyodide/v0.29.5/full/",m=["pymupdf","pillow","pydantic","httpx","cryptography","charset-normalizer"],f=[{url:"https://files.pythonhosted.org/packages/18/fe/eebf169301bd1c1c69d639e81ba226d333d35c5ad105b7cd3cfc40a44862/pdfplumber-0.11.5-py3-none-any.whl",sha256:"a6e0921a57e0ef7356001a0fd811250b0e37a0b42630a922ee48f55cdd534070"},{url:"https://files.pythonhosted.org/packages/eb/9c/e46fe7502b32d7db6af6e36a9105abb93301fa1ec475b5ddcba8b35ae23a/pdfminer.six-20231228-py3-none-any.whl",sha256:"e8d3c3310e6fbc1fe414090123ab01351634b4ecb021232206c4c9a8ca3e3b8f"}],o=t=>self.postMessage({type:"progress",message:t});async function g({url:t,sha256:r}){const e=await fetch(t);if(!e.ok)throw new Error(`Could not download the PDF reader (${e.status}).`);const i=await e.arrayBuffer(),a=new Uint8Array(await crypto.subtle.digest("SHA-256",i));if(Array.from(a,s=>s.toString(16).padStart(2,"0")).join("")!==r)throw new Error("The PDF reader download failed its integrity check.");return i}async function h(){const{loadPyodide:t}=await import(`${l}pyodide.mjs`),r=Promise.all(f.map(g));r.catch(()=>{});const e=await t({indexURL:l});await e.loadPackage(m);for(const a of await r)e.unpackArchive(a,"wheel");e.FS.mkdirTree("/app/backend");const i={__init__:p,models:_,extractor:c,answer_key:d,static_media:u};for(const[a,n]of Object.entries(i))e.FS.writeFile(`/app/backend/${a}.py`,n);return e}const b=`
import json, sys, types
sys.path.insert(0, "/app")
# pdfplumber imports pypdfium2 only for page previews, which the extractor never uses
sys.modules.setdefault("pypdfium2", types.ModuleType("pypdfium2"))
from pathlib import Path
from backend.answer_key import match_answers, parse_answer_document
from backend.extractor import extract_pdf_assessment
from backend.static_media import inline_media
`,x=`
_media = Path("/tmp/media")
_assessment = await extract_pdf_assessment(
    pdf_path=Path("/tmp/upload.pdf"),
    original_filename=upload_filename,
    title=upload_title,
    media_root=_media,
    extraction_mode="native",
)
_data = inline_media(_assessment.model_dump(), _media)
questions_json = json.dumps(_data["questions"])
json.dumps(_data, ensure_ascii=False)
`,w=`
json.dumps(match_answers(json.loads(questions_json), parse_answer_document(Path("/tmp/answers.pdf"))), ensure_ascii=False)
`;self.onmessage=async({data:{bytes:t,filename:r,title:e,answerBytes:i,questions:a}})=>{try{o("Loading the PDF reader (slower the first time)...");const n=await h();await n.runPythonAsync(b);const s={};t?(o("Extracting questions & figures..."),n.FS.writeFile("/tmp/upload.pdf",new Uint8Array(t)),n.globals.set("upload_filename",r),n.globals.set("upload_title",e||""),s.assessment=JSON.parse(await n.runPythonAsync(x))):n.globals.set("questions_json",JSON.stringify(a)),i&&(o("Matching answers..."),n.FS.writeFile("/tmp/answers.pdf",new Uint8Array(i)),s.matched=JSON.parse(await n.runPythonAsync(w))),self.postMessage({type:"done",result:s})}catch(n){console.error(n);const s=String((n==null?void 0:n.message)||n).trim().split(`
`);self.postMessage({type:"error",message:s[s.length-1].replace(/^ValueError: /,"")})}}})();
